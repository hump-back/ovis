package phone

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"ovis.sh/connection/internal/lab"
	"ovis.sh/connection/pc"
	"ovis.sh/connection/tunnel"
)

const origin = "https://localhost"

type nobody struct{}

func (nobody) Changed(string) {}

// ovis is a PC: the program, and behind it what Ovis is to it.
type ovis struct {
	t     *testing.T
	relay *lab.Relay
	to    string
	keys  []string
	say   *io.PipeWriter
	ended chan error
	at    atomic.Pointer[[]string] // where the program says it is
	sent  atomic.Int32
	hello atomic.Int32
	reads atomic.Int32 // streams that are open
	clock atomic.Int64 // so many ms the PC's clock is ahead
	looks string       // the key of one that may only watch
}

func newOvis(t *testing.T) *ovis {
	o := &ovis{t: t, relay: lab.NewRelay(t)}
	there := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/way":
			o.hello.Add(1)
			w.Header().Set("Date", time.Now().Add(time.Duration(o.clock.Load())*time.Millisecond).UTC().Format(http.TimeFormat))
			json.NewEncoder(w).Encode(map[string]any{"addresses": *o.at.Load()})
		case "/v1/files":
			w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
			fmt.Fprint(w, r.URL.Query().Get("path"))
		case "/v1/raw":
			http.SetCookie(w, &http.Cookie{Name: "of", Value: "the PC"})
			fmt.Fprint(w, r.URL.RawQuery, r.Header["Cookie"])
		case "/v1/answer":
			if r.Header.Get("X-Ovis-Tunnel-Key") == o.looks {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			o.sent.Add(1)
			io.Copy(w, r.Body)
		case "/v1/gone":
			w.WriteHeader(http.StatusConflict)
		case "/v1/stream":
			o.reads.Add(1)
			defer o.reads.Add(-1)
			for r.Context().Err() == nil {
				io.WriteString(w, "a")
				w.(http.Flusher).Flush()
				time.Sleep(50 * time.Millisecond)
			}
		case "/v1/slow":
			o.sent.Add(1)
			io.Copy(io.Discard, r.Body) // it hears of the end only after that
			<-r.Context().Done()
		case "/v1/socket":
			c, buf, _ := http.NewResponseController(w).Hijack()
			io.WriteString(c, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
			io.Copy(c, buf)
			c.Close()
		default:
			fmt.Fprint(w, r.URL.EscapedPath())
		}
	}))
	t.Cleanup(there.Close)
	o.to = there.Listener.Addr().String()
	return o
}

// starts runs the program, and waits until it is to be reached.
func (o *ovis) starts() {
	o.t.Helper()
	in, say := io.Pipe()
	hear, out := io.Pipe()
	o.say, o.ended = say, make(chan error, 1)
	ended := o.ended
	o.at.Store(&[]string{})
	up := make(chan struct{}, 10)
	go func() { ended <- pc.Run(in, out, func(func(string)) pc.Reaches { return nil }); out.Close() }()
	go func() {
		for lines := bufio.NewScanner(hear); lines.Scan(); {
			var l struct{ Lines []pc.Line }
			json.Unmarshal(lines.Bytes(), &l)
			o.at.Store(&[]string{l.Lines[0].Address})
			if l.Lines[0].Up {
				up <- struct{}{}
			}
		}
	}()
	same := base64.RawURLEncoding.EncodeToString([]byte("the same thirty-two bytes always"))
	json.NewEncoder(say).Encode(map[string]any{"secret": same, "shared": same, "relays": []string{o.relay.Name}, "to": o.to, "pass": "sesame", "keys": o.keys})
	o.t.Cleanup(o.ends)
	select {
	case <-up:
	case <-time.After(20 * time.Second):
		o.t.Fatal("the PC is not up")
	}
}

func (o *ovis) ends() {
	o.say.Close()
	select {
	case <-o.ended:
	case <-time.After(5 * time.Second):
	}
}

// pair makes a phone that knows this PC, and starts the PC with it.
func (o *ovis) pair() *Ways {
	o.t.Helper()
	p, err := NewWays(o.t.TempDir(), origin, nobody{})
	if err != nil {
		o.t.Fatal(err)
	}
	k, err := p.Key("pc")
	if err != nil {
		o.t.Fatal(err)
	}
	o.keys = append(o.keys, k)
	o.starts()
	at, _ := json.Marshal(*o.at.Load())
	if err := p.Keep("pc", string(at)); err != nil {
		o.t.Fatal(err)
	}
	o.t.Cleanup(func() { p.Only("[]") })
	return p
}

func open(t *testing.T, p *Ways) string {
	t.Helper()
	said, err := p.Open("pc")
	if err != nil {
		t.Fatal(err)
	}
	var now state
	json.Unmarshal([]byte(said), &now)
	return now.Door
}

func get(at, from string) (int, http.Header, string, error) {
	r, _ := http.NewRequest("GET", at, nil)
	if from != "" {
		r.Header.Set("Origin", from)
	}
	res, err := http.DefaultClient.Do(r)
	if err != nil {
		return 0, nil, "", err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	return res.StatusCode, res.Header, string(b), err
}

func stream(at string) (*http.Response, error) {
	r, _ := http.NewRequest("GET", at+"/v1/stream", nil)
	r.Header.Set("Origin", origin)
	return http.DefaultClient.Do(r)
}

func gets(t *testing.T, at, want string) http.Header {
	t.Helper()
	status, header, got, err := get(at, origin)
	if err != nil || status != 200 || got != want {
		t.Fatalf("%s: %d %q %v", at, status, got, err)
	}
	return header
}

func eventually(t *testing.T, limit time.Duration, p *Ways, want string) time.Duration {
	t.Helper()
	began := time.Now()
	for !strings.Contains(p.State("pc"), want) {
		if time.Since(began) > limit {
			t.Fatalf("never %s but %s", want, p.State("pc"))
		}
		time.Sleep(10 * time.Millisecond)
	}
	return time.Since(began)
}

func TestThePageAsksThroughItsDoor(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	p := o.pair()
	at := open(t, p)
	h := gets(t, at+"/v1/panes/w1%3Ap2/chat%2Fx?y=%26", "/v1/panes/w1%3Ap2/chat%2Fx")
	if h.Get("Access-Control-Allow-Origin") != origin {
		t.Errorf("the page may not read it: %v", h)
	}
	r, _ := http.NewRequest("GET", at+"/v1/raw?a=1;b=%zz", nil)
	r.Header = http.Header{"Cookie": {"of=another program"}, "Origin": {origin}}
	if res, err := http.DefaultClient.Do(r); err != nil || res.Header.Get("Set-Cookie") != "" {
		t.Errorf("%v %v", res, err)
	} else if b, _ := io.ReadAll(res.Body); string(b) != "a=1;b=%zz[]" {
		t.Errorf("arrived as %q", b)
	}
	r, _ = http.NewRequest("GET", at+"/v1/socket", nil)
	r.Header = http.Header{"Connection": {"Upgrade"}, "Upgrade": {"websocket"}, "Origin": {origin}}
	res, err := http.DefaultClient.Do(r)
	if err != nil || res.StatusCode != 101 {
		t.Fatalf("no socket: %v %v", res, err)
	}
	both := res.Body.(io.ReadWriteCloser)
	defer both.Close()
	io.WriteString(both, "hello")
	b := make([]byte, 5)
	if _, err := io.ReadFull(both, b); err != nil || string(b) != "hello" {
		t.Fatalf("%q %v", b, err)
	}
	r, _ = http.NewRequest("OPTIONS", at+"/v1/answer", nil)
	r.Header.Set("Origin", origin)
	if res, err := http.DefaultClient.Do(r); err != nil || res.StatusCode != 204 || res.Header.Get("Access-Control-Allow-Methods") != "*" {
		t.Errorf("the page may not post: %v %v", res, err)
	}
}

func TestTheDoorIsShutToWhoeverWasNotTold(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	p := o.pair()
	at := open(t, p)
	base, _ := url.Parse(at)
	file, err := p.File("pc", "/v1/files?path=a%20b")
	if err != nil {
		t.Fatal(err)
	}
	if h := gets(t, file, "a b"); h.Get("Cross-Origin-Resource-Policy") != "cross-origin" {
		t.Errorf("the page may not show it: %v", h)
	}
	gets(t, file+"/v1/other", "a b") // whatever is asked beside it, it is that file
	for name, tried := range map[string][2]string{
		"no secret":         {"http://" + base.Host + "/v1/way", origin},
		"a wrong secret":    {"http://" + base.Host + "/" + strings.Repeat("A", 26) + "/v1/way", origin},
		"another page":      {at + "/v1/way", "https://example.com"},
		"no page":           {at + "/v1/way", ""},
		"a file's place":    {strings.Join(strings.Split(file, "/")[:3], "/") + at[strings.LastIndex(at, "/"):] + "/v1/way", origin},
		"another name":      {strings.Replace(at, "127.0.0.1", "localhost", 1) + "/v1/way", origin},
		"no page at a file": {strings.Replace(file, "127.0.0.1", "localhost", 1), ""},
	} {
		if status, _, got, err := get(tried[0], tried[1]); err != nil || status != 404 || got != "" {
			t.Errorf("%s: %d %q %v", name, status, got, err)
		}
	}
}

// The system shuts the door of an app that sleeps, and any other program may stand there when it wakes up.
func TestAnotherProgramAtTheDoorIsToldNothing(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	p := o.pair()
	at := open(t, p)
	gets(t, at+"/a", "/a")
	p.lines["pc"].door.in.Close()
	base, _ := url.Parse(at)
	other, err := net.Listen("tcp", base.Host)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	heard := make(chan string, 10)
	go func() {
		for {
			c, err := other.Accept()
			if err != nil {
				return
			}
			b, _ := io.ReadAll(c)
			heard <- string(b)
		}
	}()
	p.Awake(true)
	now := open(t, p)
	if now == at || now[len(now)-26:] == at[len(at)-26:] {
		t.Errorf("still %s", now)
	}
	if moved, _ := url.Parse(now); p.Doors() != moved.Port() {
		t.Errorf("pages may ask at %s, and the door is at %s", p.Doors(), moved.Port())
	}
	gets(t, now+"/b", "/b")
	for len(heard) > 0 {
		if said := <-heard; said != "" {
			t.Errorf("told it %q", said)
		}
	}
	// nobody is there now, but somebody may have been
	p.lines["pc"].door.in.Close()
	p.Awake(true)
	then, host := open(t, p), strings.Split(now, "/")[2]
	if strings.Split(then, "/")[2] != host || then == now {
		t.Errorf("not at the same place with another secret: %s", then)
	}
	for range 150 { // more than it remembers
		if c, err := net.Dial("tcp", host); err == nil {
			c.Close()
		}
	}
	p.Awake(true)
	if again := open(t, p); again != then {
		t.Errorf("elsewhere without need: %s", again)
	}
	gets(t, then+"/c", "/c")
}

func TestWhatWasAskedForLongAgoIsNotDone(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	at := open(t, o.pair())
	gets(t, at+"/a", "/a")
	for ago, want := range map[time.Duration]string{time.Second: "", 4 * time.Second: "unsent"} {
		if res, err := post(at, ago); err != nil || res.Header.Get(tunnel.Down) != want {
			t.Errorf("%s ago: %v %v", ago, res, err)
		}
	}
	if n := o.sent.Load(); n != 1 {
		t.Errorf("arrived %d times", n)
	}
}

// post asks the PC for what does something, as the page did so long ago.
func post(at string, ago time.Duration) (*http.Response, error) {
	r, _ := http.NewRequest("POST", at+"/v1/answer", strings.NewReader("{}"))
	r.Header = http.Header{"Origin": {origin}, asked: {strconv.FormatInt(time.Now().Add(-ago).UnixMilli(), 10)}}
	return http.DefaultClient.Do(r)
}

// A phone in a lift holds what it has sent and brings it later. The PC goes by its own clock, which the phone knows: for
// one that said it is a minute earlier, what comes now has been on its way for that long.
func TestWhatTookLongToThePCIsNotDone(t *testing.T) {
	t.Parallel()
	for ahead, want := range map[time.Duration]string{0: "", time.Hour: "", -time.Minute: "unsent"} {
		o := newOvis(t)
		o.clock.Store(ahead.Milliseconds())
		at := open(t, o.pair())
		gets(t, at+"/a", "/a")
		if res, err := post(at, 0); err != nil || res.Header.Get(tunnel.Down) != want || (want == "") != (o.sent.Load() == 1) {
			t.Errorf("%s ahead: %v %v, arrived %d times", ahead, res, err, o.sent.Load())
		}
	}
}

// Requests that wait for an answer when the network changes: the browser's client asks again by itself, just as the line
// closes, which kept it from closing, or hung on the closed one, for two minutes.
func TestNothingHangsWhereTheNetworkChanges(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	p := o.pair()
	at := open(t, p)
	for range 20 {
		eventually(t, 5*time.Second, p, `"connected"`)
		gets(t, at+"/a", "/a")
		var all sync.WaitGroup
		var over atomic.Int32
		before := o.sent.Load()
		for range 6 {
			all.Go(func() {
				defer over.Add(1)
				ctx, cancel := context.WithTimeout(context.Background(), 600*time.Millisecond)
				defer cancel()
				r, _ := http.NewRequestWithContext(ctx, "GET", at+"/v1/slow", nil)
				r.Header.Set("Origin", origin)
				if res, err := http.DefaultClient.Do(r); err == nil {
					res.Body.Close()
				}
			})
		}
		// they wait at the PC, or gave up before they came there, as on a machine that has much to do
		for o.sent.Load() < before+6 && over.Load() < 6 {
			time.Sleep(time.Millisecond)
		}
		p.Network()
		began := time.Now()
		gets(t, at+"/b", "/b")
		if took := time.Since(began); took > 5*time.Second {
			t.Fatalf("the next one took %s", took)
		}
		all.Wait()
	}
}

// Whatever happens to the line, what is asked afterwards arrives, without the page doing anything about it.
func TestTheLineComesBack(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	p := o.pair()
	at := open(t, p)
	eventually(t, 10*time.Second, p, `"connected"`)

	p.Network()
	gets(t, at+"/a", "/a")

	res, err := stream(at)
	if err != nil {
		t.Fatal(err)
	}
	slow := make(chan string)
	go func() {
		_, h, _, _ := get(at+"/v1/slow", origin)
		slow <- h.Get(tunnel.Down)
	}()
	for o.sent.Load() == 0 {
		time.Sleep(10 * time.Millisecond)
	}
	o.ends()
	if _, err := io.Copy(io.Discard, res.Body); err == nil {
		t.Error("what was cut looks whole")
	}
	if said := <-slow; said != "unsure" {
		t.Errorf("what the PC has heard of is %q", said)
	}
	t.Logf("heard of the PC's end after %s", eventually(t, 6*time.Second, p, `"connecting"`))
	time.Sleep(2 * time.Second)
	began := time.Now()
	o.starts()
	t.Logf("the PC took %s to be up", time.Since(began))
	t.Logf("there again %s later", eventually(t, 10*time.Second, p, `"connected"`))
	gets(t, at+"/b", "/b")

	one := p.lines["pc"]
	if err := p.Drop("pc"); err != nil {
		t.Fatal(err)
	}
	if err := one.until(t.Context(), func() bool { return one.way == nil }); err != nil {
		t.Error("the line with the key that was dropped stands")
	}
	if c, err := net.Dial("tcp", strings.Split(at, "/")[2]); err == nil {
		c.Close()
		t.Error("its door is open")
	}
}

// The way to the PC goes on being there and brings nothing any more, as in a lift. The phone finds out by itself.
func TestASilentLineIsMadeAnew(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	p := o.pair()
	at := open(t, p)
	eventually(t, 10*time.Second, p, `"connected"`)
	stands := func() *way {
		p.mu.Lock()
		defer p.mu.Unlock()
		return p.lines["pc"].way
	}
	first := stands()
	first.Close() // nothing goes in or out, and nobody says so
	began := time.Now()
	for stands() == first || stands() == nil {
		if time.Since(began) > 20*time.Second {
			t.Fatal("still the dead line")
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Logf("another line after %s", time.Since(began))
	gets(t, at+"/a", "/a")
	p.Again("pc") // does nothing to one that stands
	o.ends()
	eventually(t, 6*time.Second, p, `"connecting"`)
	began = time.Now()
	if res, err := post(at, 0); err != nil || res.Header.Get(tunnel.Down) != "unsent" || time.Since(began) > time.Second {
		t.Errorf("the page still waits with what it sends: %v %v", res, err)
	}
	if status, header, _, err := get(at+"/a", origin); err != nil || status != 502 || header.Get(tunnel.Down) != "unsent" || header.Get("Access-Control-Allow-Origin") != origin {
		t.Errorf("the page is not told: %d %v %v", status, header, err)
	}
}

func TestItGreetsAlsoWhileMuchComes(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	res, err := stream(open(t, o.pair()))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	go io.Copy(io.Discard, res.Body)
	for began := time.Now(); o.hello.Load() < 2; time.Sleep(100 * time.Millisecond) {
		if time.Since(began) > greetEvery+3*time.Second {
			t.Fatal("the PC does not hear from it")
		}
	}
}

func TestItRestsWhileNobodyLooks(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	p := o.pair()
	at := open(t, p)
	eventually(t, 10*time.Second, p, `"connected"`)
	p.Awake(false)
	// what is on its way goes on for somebody who is back soon
	res, err := stream(at)
	if err != nil {
		t.Fatal(err)
	}
	ended := make(chan struct{})
	go func() { io.Copy(io.Discard, res.Body); close(ended) }()
	time.Sleep(12 * time.Second)
	p.Awake(true)
	select {
	case <-ended:
		t.Error("cut, though the line stood")
	case <-time.After(2 * time.Second):
	}
	p.Awake(false)
	eventually(t, restAfter+2*time.Second, p, `"off"`)
	time.Sleep(500 * time.Millisecond)
	if n := o.reads.Load(); n != 0 {
		t.Errorf("the PC still sends to %d", n)
	}
	p.Awake(true)
	t.Logf("there again after %s", eventually(t, 5*time.Second, p, `"connected"`))
	gets(t, at+"/a", "/a")
}

func TestAnAnswerGoesWithoutThePage(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	p := o.pair()
	p.Awake(false)
	if !p.Has("pc") || p.Has("p") || p.Has("other") {
		t.Error("not this PC alone")
	}
	if got := p.Send("other", "/v1/answer", "{}", 1); got != 0 {
		t.Errorf("to a PC that is not known: %d", got)
	}
	if got := p.Send("pc", "/v1/answer", `{"request":"1"}`, 10); got != http.StatusOK {
		t.Fatal(got)
	}
	eventually(t, time.Second, p, `"off"`)
	// what the PC refuses is an answer too
	if got := p.Send("pc", "/v1/gone", "{}", 10); got != http.StatusConflict {
		t.Error(got)
	}
	o.ends()
	began := time.Now()
	if got := p.Send("pc", "/v1/answer", `{"request":"2"}`, 3); got != 0 || time.Since(began) > 4*time.Second {
		t.Errorf("after %s: %d", time.Since(began), got)
	}
	started := make(chan struct{})
	go func() { time.Sleep(time.Second); o.starts(); close(started) }()
	if got := p.Send("pc", "/v1/answer", `{"request":"2"}`, 20); got != http.StatusOK {
		t.Error(got)
	}
	<-started
	if n := o.sent.Load(); n != 2 {
		t.Errorf("arrived %d times", n)
	}
	if got := p.Send("pc", "/v1/slow", "{}", 2); got != -1 {
		t.Errorf("it arrived, and nobody heard what came of it: %d", got)
	}
	if n := o.sent.Load(); n != 3 {
		t.Errorf("what may have arrived was sent again: %d times in all", n)
	}
}

func TestAnAnswerGoesOverThePairingThatMayGiveIt(t *testing.T) {
	t.Parallel()
	o := newOvis(t)
	p, err := NewWays(t.TempDir(), origin, nobody{})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"pc.1", "pc.2", "pc.gone"} {
		k, err := p.Key(id)
		if err != nil {
			t.Fatal(err)
		}
		if id != "pc.gone" { // that one was removed on the PC
			o.keys = append(o.keys, k)
		}
	}
	o.looks = o.keys[0]
	o.starts()
	// the one that may only watch is asked first: its line stands before there is another
	p.keep(p.lines["pc.1"], *o.at.Load())
	if got := p.Send("pc", "/v1/answer", "{}", 10); got != http.StatusForbidden {
		t.Errorf("one that may only watch: %d", got)
	}
	p.keep(p.lines["pc.gone"], *o.at.Load())
	if got := p.Send("pc", "/v1/answer", "{}", 3); got != http.StatusForbidden {
		t.Errorf("and no other gets through: %d", got)
	}
	p.keep(p.lines["pc.2"], *o.at.Load())
	for range 3 {
		if got := p.Send("pc", "/v1/answer", "{}", 10); got != http.StatusOK {
			t.Error(got)
		}
	}
	if n := o.sent.Load(); n != 3 {
		t.Errorf("arrived %d times", n)
	}
	p.Only(`["pc.1"]`)
	if got := p.Send("pc", "/v1/answer", "{}", 10); got != http.StatusForbidden {
		t.Errorf("where none may: %d", got)
	}
}

func TestWhatIsKept(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	start := func() *Ways {
		p, err := NewWays(dir, origin, nobody{})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	p := start()
	knows := func(pc string) bool { _, err := p.find(pc); return err == nil }
	one, _ := p.Key("one")
	other, _ := p.Key("other")
	if one == other || knows("one") {
		t.Fatal("two PCs, one key")
	}
	if _, err := p.Open("one"); err == nil {
		t.Error("opened without an address")
	}
	// what a PC says of itself may be anything
	p.Keep("one", `["tcx","tcx","tc`+strings.Repeat("a", 2000)+`","tcy","tc1","tc2","tc3","tc4","tc5","tc6","tc7"]`)
	if got := p.Addresses("one"); got != `["tcx","tcy","tc1","tc2","tc3","tc4","tc5","tc6"]` {
		t.Errorf("kept %s", got)
	}
	p.Keep("one", `["tcx"]`)
	// a greeting that comes over a line which is another one by now
	p.keep(p.lines["other"], []string{"tcy"})
	was := p.lines["other"]
	p.Drop("other")
	other, _ = p.Key("other")
	p.keep(was, []string{"tcz"})
	if knows("other") {
		t.Error("a line that is gone says where the PC is")
	}
	p = start()
	if again, _ := p.Key("one"); again != one || !knows("one") || knows("other") {
		t.Error("another one after a start")
	}
	if p.Only("null") == nil {
		t.Error("no list drops all")
	}
	p.Only(`["other"]`)
	p = start()
	if again, _ := p.Key("one"); again == one || knows("one") {
		t.Error("not forgotten")
	}
	p.Keep("other", `["tcx"]`)
	p.Keep("other", `[]`)
	if again, _ := p.Key("other"); again != other || knows("other") {
		t.Error("a PC that has no such way any more")
	}
	p.Keep("other", `["tcx"]`)
	p.File("other", "/a")
	if len(strings.Split(p.Doors(), ",")) != 1 || p.Doors() == "" {
		t.Errorf("one door for the files, and pages may ask at %q", p.Doors())
	}
	if p.Drop("other") != nil || p.Doors() != "" || p.Drop("nobody") != nil || knows("other") {
		t.Error("the key is there still")
	}
	fresh, _ := p.Key("other")
	p = start()
	if again, _ := p.Key("other"); fresh == other || again != fresh {
		t.Error("no new key for a PC that has the old one from another device")
	}
	if info, err := os.Stat(dir + "/ways.json"); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("%v %v", info, err)
	}
	os.WriteFile(dir+"/ways.json", []byte("{"), 0o600)
	if _, err := start().Key("one"); err != nil {
		t.Errorf("a damaged file is in the way for ever: %v", err)
	}
}
