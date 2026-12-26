package pc

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"ovis.sh/connection/internal/lab"
	"ovis.sh/connection/tunnel"
)

func init() { askEvery = time.Second }

func nobody(func(string)) Reaches { return nil }

// ovis is the program with what Ovis is to it: somebody who tells it things, and a place that gets the requests.
type ovis struct {
	t     *testing.T
	there *httptest.Server
	first told
	say   io.WriteCloser
	lines chan []Line
	ended chan error
	asked chan *http.Request
}

func start(t *testing.T, relays ...string) *ovis {
	o := &ovis{t: t, lines: make(chan []Line, 100), ended: make(chan error, 1), asked: make(chan *http.Request, 100)}
	there := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o.asked <- r
		switch r.URL.Path {
		case "/waits":
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		case "/breaks":
			panic(http.ErrAbortHandler)
		case "/length":
			n, _ := io.Copy(io.Discard, r.Body)
			fmt.Fprint(w, n)
		case "/stream": // says a letter every 50 ms
			for r.Context().Err() == nil {
				io.WriteString(w, "a")
				w.(http.Flusher).Flush()
				time.Sleep(50 * time.Millisecond)
			}
		case "/echo":
			c, buf, _ := http.NewResponseController(w).Hijack()
			io.WriteString(c, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
			io.Copy(c, buf)
			c.Close()
		}
	}))
	t.Cleanup(there.Close)
	o.there = there
	o.first = told{Secret: secret().String(), Shared: secret().String(), Relays: relays, To: there.Listener.Addr().String(), Pass: "sesame"}
	o.run()
	return o
}

func (o *ovis) run() {
	in, say := io.Pipe()
	hear, out := io.Pipe()
	o.say = say
	o.t.Cleanup(func() { say.Close() })
	go func() { o.ended <- Run(in, out, nobody); out.Close() }()
	go func() {
		for lines := bufio.NewScanner(hear); lines.Scan(); {
			var l struct{ Lines []Line }
			json.Unmarshal(lines.Bytes(), &l)
			o.lines <- l.Lines
		}
	}()
	o.tell(o.first)
}

func (o *ovis) tell(what told) { json.NewEncoder(o.say).Encode(what) }

// up waits until the relay brings the PC what is sent to it, and gives its address.
func (o *ovis) up() string {
	o.t.Helper()
	for late := time.After(20 * time.Second); ; {
		select {
		case l := <-o.lines:
			if l[0].Up {
				return l[0].Address
			}
		case <-late:
			o.t.Fatal("not up")
		}
	}
}

func secret() (s tunnel.Secret) {
	rand.Read(s[:])
	return s
}

type phone struct {
	*tunnel.Way
	web *http.Client
}

func dial(t *testing.T, address string, mine tunnel.Secret) phone {
	t.Helper()
	w, err := tunnel.Dial(address, mine)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(w.Close)
	return phone{w, &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return w.Open(ctx) },
	}}}
}

func (p phone) reach(d time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	return p.Reach(ctx)
}

func (p phone) ask(path string, header http.Header) (*http.Response, error) {
	r, _ := http.NewRequest("GET", "http://pc"+path, nil)
	if header != nil {
		r.Header = header
	}
	return p.web.Do(r)
}

func must[T any](t *testing.T) func(T, error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

func TestOvisHearsWhoAsksFromTheTunnelAndNotFromThePhone(t *testing.T) {
	t.Parallel()
	o, mine := start(t, lab.NewRelay(t).Name), secret()
	at := o.up()
	o.tell(told{Keys: []string{mine.Key().String()}})
	p := dial(t, at, mine)
	for name, lie := range map[string]http.Header{
		"nothing":                               {},
		"a lie":                                 {keyHeader: {"somebody"}, passHeader: {"open"}},
		"two lies":                              {keyHeader: {"somebody", "else"}},
		"a header that the way is told to drop": {"Connection": {keyHeader + ", " + passHeader}, keyHeader: {"somebody"}},
	} {
		must[*http.Response](t)(p.ask("/x?z=1;&y=%zz", lie)).Body.Close()
		r := <-o.asked
		if got := r.Header.Values(keyHeader); len(got) != 1 || got[0] != mine.Key().String() {
			t.Errorf("%s: Ovis took it for %v", name, got)
		}
		if got := r.Header.Values(passHeader); len(got) != 1 || got[0] != "sesame" {
			t.Errorf("%s: the pass was %v", name, got)
		}
		if r.URL.String() != "/x?z=1;&y=%zz" {
			t.Errorf("%s: asked for %s", name, r.URL)
		}
	}
}

func TestASocketGoesThrough(t *testing.T) {
	t.Parallel()
	o, mine := start(t, lab.NewRelay(t).Name), secret()
	at := o.up()
	o.tell(told{Keys: []string{mine.Key().String()}})
	res := must[*http.Response](t)(dial(t, at, mine).ask("/echo", http.Header{"Connection": {"Upgrade"}, "Upgrade": {"websocket"}}))
	both, ok := res.Body.(io.ReadWriteCloser)
	if !ok {
		t.Fatalf("no socket: %s", res.Status)
	}
	defer both.Close()
	io.WriteString(both, "hello")
	b := make([]byte, 5)
	if _, err := io.ReadFull(both, b); err != nil || string(b) != "hello" {
		t.Fatalf("%q %v", b, err)
	}
}

// A phone that slept, or a network that held what it was given, brings much later what somebody typed long ago.
func TestWhatComesAfterALongSilenceIsNotTyped(t *testing.T) {
	t.Parallel()
	o, mine := start(t, lab.NewRelay(t).Name), secret()
	at := o.up()
	o.tell(told{Keys: []string{mine.Key().String()}})
	p := dial(t, at, mine)
	both := must[*http.Response](t)(p.ask("/echo", http.Header{"Connection": {"Upgrade"}, "Upgrade": {"websocket"}})).Body.(io.ReadWriteCloser)
	defer both.Close()
	io.WriteString(both, "hello")
	b := make([]byte, 5)
	if _, err := io.ReadFull(both, b); err != nil {
		t.Fatal(err)
	}
	time.Sleep(longSilent + time.Second)
	io.WriteString(both, "later")
	if n, err := io.ReadFull(both, b); err == nil || n > 0 {
		t.Errorf("typed: %q", b[:n])
	}
	if res, err := p.ask("/x", nil); err != nil || res.StatusCode != 200 {
		t.Errorf("a new connection: %v %v", res, err)
	}
}

// Its beginning came in time, and the rest much later.
func TestTheEndOfARequestMayNotComeLateEither(t *testing.T) {
	t.Parallel()
	o, mine := start(t, lab.NewRelay(t).Name), secret()
	at := o.up()
	o.tell(told{Keys: []string{mine.Key().String()}})
	p := dial(t, at, mine)
	for _, is := range []struct {
		wait  time.Duration
		down  string
		heard int
	}{{0, "", 1}, {2 * time.Second, "unsent", 0}} {
		c := must[net.Conn](t)(p.Open(t.Context()))
		fmt.Fprintf(c, "POST /length HTTP/1.1\r\nHost: pc\r\n%s: %d\r\nContent-Length: 4\r\n\r\nda", tunnel.Until, time.Now().Add(time.Second).UnixMilli())
		time.Sleep(is.wait)
		io.WriteString(c, "ta")
		res, err := http.ReadResponse(bufio.NewReader(c), nil)
		if err != nil || res.Header.Get(tunnel.Down) != is.down || len(o.asked) != is.heard {
			t.Errorf("after %s: %v %v, Ovis heard of %d", is.wait, res, err, len(o.asked))
		}
		for len(o.asked) > 0 {
			<-o.asked
		}
	}
}

func TestAStrangerWhoKnowsTheAddressGetsNoAnswer(t *testing.T) {
	t.Parallel()
	o := start(t, lab.NewRelay(t).Name)
	at := o.up()
	o.tell(told{Keys: []string{secret().Key().String()}})
	if err := dial(t, at, secret()).reach(3 * time.Second); err == nil {
		t.Error("was let in")
	}
	if len(o.asked) > 0 {
		t.Error("Ovis was asked")
	}
}

// cut fails unless what streams ends within a second.
func cut(t *testing.T, body io.Reader) {
	t.Helper()
	ended := make(chan struct{})
	go func() { io.Copy(io.Discard, body); close(ended) }()
	select {
	case <-ended:
	case <-time.After(time.Second):
		t.Error("still connected after a second")
	}
}

// out fails if somebody who may not come in any more still gets a word through, at once or a little later.
func out(t *testing.T, o *ovis, at string, who tunnel.Secret) {
	t.Helper()
	late := dial(t, at, who)
	late.web.Timeout = time.Second
	if _, err := late.ask("/x", nil); err == nil || len(o.asked) > 0 {
		t.Error("asked again")
	}
	time.Sleep(500 * time.Millisecond) // the tunnel goes a moment after the connections
	if err := dial(t, at, who).reach(2 * time.Second); err == nil {
		t.Error("came back")
	}
}

func TestARemovedPhoneIsOutAtOnceAndTheOthersStay(t *testing.T) {
	t.Parallel()
	o, gone, stays := start(t, lab.NewRelay(t).Name), secret(), secret()
	at := o.up()
	o.tell(told{Keys: []string{gone.Key().String(), stays.Key().String()}})
	a, b := dial(t, at, gone), dial(t, at, stays)
	streamA := must[*http.Response](t)(a.ask("/stream", nil)).Body
	streamB := must[*http.Response](t)(b.ask("/stream", nil)).Body
	<-o.asked
	<-o.asked
	o.tell(told{Keys: []string{stays.Key().String()}})
	cut(t, streamA)
	a.web.Timeout = time.Second // its tunnel stands for a moment more
	if _, err := a.ask("/x", nil); err == nil || len(o.asked) > 0 {
		t.Error("asked again over the tunnel it had")
	}
	out(t, o, at, gone)
	if _, err := io.ReadFull(streamB, make([]byte, 100)); err != nil {
		t.Errorf("the other phone was cut: %v", err)
	}
}

// length sends so many bytes and gives how many arrived, as Ovis says it.
func (p phone) length(n int64) (string, error) {
	r, _ := http.NewRequest("POST", "http://pc/length", io.LimitReader(rand.Reader, n))
	res, err := p.web.Do(r)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	return string(b), err
}

func TestAPhoneIsFoundOverEitherOfTwoRelays(t *testing.T) {
	t.Parallel()
	o, mine := start(t, lab.NewRelay(t).Name, lab.NewRelay(t).Name), secret()
	o.tell(told{Keys: []string{mine.Key().String()}})
	var now []Line
	for late := time.After(20 * time.Second); len(now) != 2 || !now[0].Up || !now[1].Up; {
		select {
		case now = <-o.lines:
		case <-late:
			t.Fatalf("not up: %v", now)
		}
	}
	for _, l := range now {
		if got, err := dial(t, l.Address, mine).length(3 << 20); err != nil || got != fmt.Sprint(3<<20) {
			t.Errorf("%s: %q %v", l.Relay, got, err)
		}
	}
}

// A phone that changes its network again and again leaves its connections behind, and still finds room for a new one.
func TestConnectionsThatNobodyUsesKeepNobodyOut(t *testing.T) {
	t.Parallel()
	o, mine := start(t, lab.NewRelay(t).Name), secret()
	at := o.up()
	o.tell(told{Keys: []string{mine.Key().String()}})
	p := dial(t, at, mine)
	stream := must[*http.Response](t)(p.ask("/stream", nil)).Body
	<-o.asked
	for i := range maxFromOne + 20 {
		one := phone{p.Way, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return p.Open(ctx) },
		}}}
		res, err := one.ask("/x", nil)
		if err != nil {
			t.Fatalf("the connection number %d: %v", i, err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		<-o.asked
	}
	if _, err := io.ReadFull(stream, make([]byte, 10)); err != nil {
		t.Errorf("one that is in use had to go: %v", err)
	}
	for i := range maxFromOne + 5 {
		if _, err := p.ask("/waits", nil); err != nil {
			t.Fatalf("with %d in use: %v", i, err)
		}
		<-o.asked
	}
}

func TestThePhoneIsToldWhetherOvisHasHeardOfARequest(t *testing.T) {
	t.Parallel()
	o, mine := start(t, lab.NewRelay(t).Name), secret()
	at := o.up()
	o.tell(told{Keys: []string{mine.Key().String()}})
	p := dial(t, at, mine)
	res := must[*http.Response](t)(p.ask("/breaks", nil))
	if said := res.Header.Get(tunnel.Down); res.StatusCode != 502 || said != "unsure" {
		t.Errorf("%d %q of one that Ovis broke off", res.StatusCode, said)
	}
	o.there.Close()
	res = must[*http.Response](t)(p.ask("/x", nil))
	if said := res.Header.Get(tunnel.Down); res.StatusCode != 502 || said != "unsent" {
		t.Errorf("%d %q without Ovis", res.StatusCode, said)
	}
}

// Behind a big photo on a slow line the PC's question to itself comes far too late. That is no dead line.
func TestABusyLineIsNoDeadOne(t *testing.T) {
	const relayed = "TS_DEBUG_ALWAYS_USE_DERP" // for the whole process, so it is one of its own
	if os.Getenv(relayed) == "" {
		t.Parallel()
		alone := exec.Command(os.Args[0], "-test.run=^"+t.Name()+"$", "-test.v")
		alone.Env = append(os.Environ(), relayed+"=1")
		said, err := alone.CombinedOutput()
		if t.Logf("%s", said); err != nil {
			t.Fail()
		}
		return
	}
	r := lab.NewRelay(t)
	o, mine := start(t, r.Name), secret()
	at := o.up()
	o.tell(told{Keys: []string{mine.Key().String()}})
	p := dial(t, at, mine)
	if err := p.reach(5 * time.Second); err != nil {
		t.Fatal(err)
	}
	r.Slow.Store(20_000)
	began := time.Now()
	if got, err := p.length(300_000); err != nil || got != "300000" {
		t.Errorf("%q %v", got, err)
	}
	t.Logf("it took %s", time.Since(began))
	for len(o.lines) > 0 {
		if l := <-o.lines; !l[0].Up {
			t.Error("it was taken for dead")
		}
	}
}

// The line to the relay dies without a word. The PC has to find out by itself; a phone with a direct way keeps it.
func TestADeadLineIsMadeAnewAndADirectPhoneStays(t *testing.T) {
	t.Parallel()
	r := lab.NewRelay(t)
	o, mine, second := start(t, r.Name), secret(), secret()
	at := o.up()
	o.tell(told{Keys: []string{mine.Key().String(), second.Key().String()}})
	p := dial(t, at, mine)
	stream := must[*http.Response](t)(p.ask("/stream", nil)).Body
	for late := time.Now().Add(20 * time.Second); ; {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		path, _, _ := p.Path(ctx)
		cancel()
		if path != "" && path != "relay" {
			break
		}
		if time.Now().After(late) {
			t.Fatal("no direct way")
		}
	}
	ticks := make(chan time.Time, 10000)
	go func() {
		defer close(ticks)
		for b := make([]byte, 100); ; {
			if _, err := stream.Read(b); err != nil {
				return
			}
			ticks <- time.Now()
		}
	}()
	r.Forget()
	began := time.Now()
	if err := dial(t, at, second).reach(time.Second); err == nil {
		t.Fatal("this test does not cut the line")
	}
	for dial(t, at, second).reach(2*time.Second) != nil {
		if time.Since(began) > 40*time.Second {
			t.Fatal("not to be reached any more")
		}
	}
	t.Logf("reached again after %s", time.Since(began).Round(100*time.Millisecond))
	for last, until := began, time.Now().Add(time.Second); last.Before(until); {
		select {
		case tick, ok := <-ticks:
			if !ok || tick.Sub(last) > 2*time.Second {
				t.Fatalf("the phone with a direct way heard nothing for %s, or was cut (%t)", tick.Sub(last), !ok)
			}
			last = tick
		case <-time.After(2 * time.Second):
			t.Fatal("the phone with a direct way hears nothing any more")
		}
	}
}

func TestPhonesHearAtOnceThatOvisEndsAndFindTheNextOneAtTheSameAddress(t *testing.T) {
	t.Parallel()
	o, mine := start(t, lab.NewRelay(t).Name), secret()
	at := o.up()
	o.first.Keys = []string{mine.Key().String()}
	o.tell(o.first)
	stream := must[*http.Response](t)(dial(t, at, mine).ask("/stream", nil)).Body
	o.say.Close()
	cut(t, stream)
	select {
	case err := <-o.ended:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the program goes on")
	}
	o.run()
	if again := o.up(); again != at {
		t.Fatalf("another address: %s", again)
	}
	if err := dial(t, at, mine).reach(5 * time.Second); err != nil {
		t.Fatal(err)
	}
}

func TestWhatOvisSaysWrongEndsTheProgram(t *testing.T) {
	for _, line := range []string{"", "{", `{"secret":"x"}`, `{"secret":"` + strings.Repeat("A", 43) + `","shared":"` + strings.Repeat("A", 43) + `","keys":["x"]}`} {
		if Run(strings.NewReader(line+"\n"), io.Discard, nobody) == nil {
			t.Errorf("%q was taken", line)
		}
	}
}
