package phone

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptrace"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"ovis.sh/connection/tunnel"
)

const (
	quietAfter = 5 * time.Second        // of silence the PC is asked for a word, and again after each patience
	patience   = 4 * time.Second        // two of them without a single byte, and the line is dead
	greetEvery = 10 * time.Second       // also while much comes: after 20 s without a word the PC takes what was open for lost
	goodbye    = 700 * time.Millisecond // so long the last bytes of an end that says so may take
	headStart  = 1500 * time.Millisecond
	mostRest   = 30 * time.Second // between two attempts, while somebody waits: a PC may be off for the night
	stoodStill = 2 * time.Second  // if nothing of the app ran for so long, the line is dead: Android cuts what an app that it stops has open
)

// attempts is how long the first and the later attempts to connect may take. It takes about eight round trips.
var attempts = []time.Duration{8 * time.Second, 12 * time.Second, 25 * time.Second}

type state struct {
	Phase   string `json:"phase"`             // "off", "connecting", "connected"
	Door    string `json:"door,omitempty"`    // where the page asks, once it was opened: "http://127.0.0.1:12345/secret"
	Path    string `json:"path,omitempty"`    // once connected: "relay", "lan", "tailscale", "internet"
	Ms      int64  `json:"ms,omitempty"`      // there and back
	Problem string `json:"problem,omitempty"` // of the last attempt
}

// line is one PC and the line to it. What is behind the lock of Ways says so.
type line struct {
	phone *Ways
	id    string
	door  *door
	files *door

	// under Ways.mu; whoever changes one of the first five says so (touchLocked)
	kept    kept
	open    bool // the page wants to reach it
	asks    int  // so many answers are on their way from outside of the page
	ended   bool
	way     *way
	state   state
	drop    context.CancelFunc
	changed chan struct{} // closed whenever one of them is another one
}

// way is a line that stands.
type way struct {
	*tunnel.Way
	web   *http.Transport
	doubt chan struct{} // the PC ended the last connection there was: an Ovis that ends or is updated ends them all
	ahead atomic.Int64  // so many ms is the PC's clock ahead of this phone's
	mu    sync.Mutex
	open  map[*conn]bool
}

type conn struct {
	net.Conn
	way *way
}

func (c *conn) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	if err != nil && c.way.wasLast(c) {
		select {
		case c.way.doubt <- struct{}{}:
		default:
		}
	}
	return n, err
}

func (c *conn) Close() error {
	c.way.wasLast(c)
	return c.Conn.Close()
}

// wasLast takes c for closed, and says whether it was the last open one.
func (w *way) wasLast(c *conn) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	was := w.open[c]
	delete(w.open, c)
	return was && len(w.open) == 0
}

// ends closes the line. The PC hears of it first where it is told, or it keeps what was open for long.
func (w *way) ends(told bool) {
	if told {
		w.mu.Lock()
		open := slices.Collect(maps.Keys(w.open))
		w.mu.Unlock()
		for _, c := range open {
			c.Close()
		}
		ctx, cancel := context.WithTimeout(context.Background(), goodbye)
		defer cancel()
		w.Goodbye(ctx)
	}
	w.Close()
}

func newLine(p *Ways, id string, k kept) *line {
	k.Addresses = few(k.Addresses)
	one := &line{phone: p, id: id, kept: k, state: state{Phase: "off"}, changed: make(chan struct{})}
	one.door, one.files = newDoor(p.origin, page{one}), newDoor(p.origin, page{one})
	go one.run()
	return one
}

func (c *line) touchLocked() {
	close(c.changed)
	c.changed = make(chan struct{})
	if !c.wantedLocked() {
		c.dropLocked()
	}
}

// dropLocked ends the line, and from here on nothing is asked over it any more.
func (c *line) dropLocked() {
	if c.drop != nil {
		c.drop()
		c.way = nil
	}
}

func (c *line) anewLocked() {
	c.dropLocked()
	c.touchLocked()
}

func (c *line) endLocked() {
	c.ended = true
	c.door.close()
	c.files.close()
	c.anewLocked()
}

func (c *line) wantedLocked() bool {
	return !c.ended && len(c.kept.Addresses) > 0 && (c.asks > 0 || c.open && !c.phone.restsLocked())
}

// until waits until ok, which is asked under the lock.
func (c *line) until(ctx context.Context, ok func() bool) error {
	for {
		c.phone.mu.Lock()
		is, changed := ok(), c.changed
		c.phone.mu.Unlock()
		if is {
			return nil
		}
		select {
		case <-changed:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func (c *line) show(s state) { c.showWhile(nil, s) }

// showWhile is show, but says nothing once w, where one is given, is not the line any more.
func (c *line) showWhile(w *way, s state) {
	c.phone.mu.Lock()
	same := c.state == s || w != nil && c.way != w
	if !same {
		c.state = s
	}
	c.phone.mu.Unlock()
	if !same {
		c.phone.hears.Changed(c.id)
	}
}

func (c *line) run() {
	for failed := 0; ; {
		var ctx context.Context
		c.until(context.Background(), func() bool {
			if c.ended || c.wantedLocked() {
				ctx, c.drop = context.WithCancel(context.Background())
				return true
			}
			return false
		})
		c.phone.mu.Lock()
		ended := c.ended
		c.phone.mu.Unlock()
		if ended {
			c.show(state{Phase: "off"})
			return
		}
		if failed == 0 {
			c.show(state{Phase: "connecting"})
		}
		w, err := c.dial(ctx, attempts[min(failed, len(attempts)-1)])
		if err == nil {
			failed = 0
			c.stand(w)
			c.show(state{Phase: "connected", Path: "relay"})
			go c.watch(ctx, w)
			var well bool
			well, err = c.hold(ctx, w)
			c.stand(nil)
			c.phone.mu.Lock()
			waited := c.wantedLocked()
			c.phone.mu.Unlock()
			w.ends(well && !waited)
		} else if ctx.Err() == nil {
			failed++
		}
		c.phone.mu.Lock()
		dropped, wanted, changed := ctx.Err() != nil, c.wantedLocked(), c.changed
		c.drop()
		c.phone.mu.Unlock()
		switch {
		case !wanted:
			failed = 0
			c.show(state{Phase: "off"})
		case dropped:
			failed = 0
		default:
			c.show(state{Phase: "connecting", Problem: err.Error()})
			if failed > 0 {
				select {
				case <-changed: // the page, the network or somebody's press
				case <-time.After(min(time.Duration(failed*failed)*100*time.Millisecond, mostRest)):
				}
			}
		}
	}
}

func (c *line) stand(w *way) {
	c.phone.mu.Lock()
	defer c.phone.mu.Unlock()
	c.way = w
	c.touchLocked()
}

// dial tries every address that the PC has told, the later ones a moment after the first, and takes the first that
// answers.
func (c *line) dial(ctx context.Context, limit time.Duration) (*way, error) {
	c.phone.mu.Lock()
	k := c.kept
	c.phone.mu.Unlock()
	mine, err := tunnel.ParseSecret(k.Secret)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	type tried struct {
		way *way
		err error
	}
	all := make(chan tried, len(k.Addresses))
	for i, address := range k.Addresses {
		go func() {
			select {
			case <-ctx.Done():
				all <- tried{nil, ctx.Err()}
			case <-time.After(time.Duration(i) * headStart):
				w, err := c.reach(ctx, address, mine)
				all <- tried{w, err}
			}
		}()
	}
	for left := len(k.Addresses); left > 0; left-- {
		t := <-all
		if t.err != nil {
			err = t.err
			continue
		}
		go func() { // who came second
			for range left - 1 {
				if late := <-all; late.way != nil {
					late.way.Close()
				}
			}
		}()
		return t.way, nil
	}
	return nil, err
}

// reach makes a line and hears the greeting, with which the PC tells where it is to be found from now on.
func (c *line) reach(ctx context.Context, address string, mine tunnel.Secret) (*way, error) {
	t, err := tunnel.Dial(address, mine)
	if err != nil {
		return nil, err
	}
	w := &way{Way: t, doubt: make(chan struct{}, 1), open: map[*conn]bool{}}
	w.web = &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			it, err := t.Open(ctx)
			if err != nil {
				return nil, err
			}
			c := &conn{it, w}
			w.mu.Lock()
			w.open[c] = true
			w.mu.Unlock()
			return c, nil
		},
		MaxIdleConnsPerHost: 16, IdleConnTimeout: 4 * time.Minute, DisableCompression: true,
	}
	if err = t.Reach(ctx); err != nil {
		err = fmt.Errorf("the PC does not answer: %w", err)
	} else {
		if err = c.greet(ctx, w); err == nil {
			return w, nil
		}
	}
	w.Close()
	return nil, err
}

// greet hears from the PC where it is to be found, and what time it has.
func (c *line) greet(ctx context.Context, w *way) error {
	began := time.Now()
	res, b, err := ask(ctx, w, http.MethodGet, "/v1/way", "")
	if err != nil {
		return fmt.Errorf("Ovis does not answer: %w", err)
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("Ovis refuses this phone (%d)", res.StatusCode)
	}
	var hello struct{ Addresses []string }
	if err = json.Unmarshal(b, &hello); err != nil {
		return err
	}
	there, err := http.ParseTime(res.Header.Get("Date"))
	if err != nil {
		return err
	}
	w.ahead.Store(there.UnixMilli() - began.Add(time.Since(began)/2).UnixMilli())
	if len(few(hello.Addresses)) > 0 { // none for a moment, while its relays do not answer it
		c.phone.keep(c, hello.Addresses)
	}
	return nil
}

func ask(ctx context.Context, w http.RoundTripper, method, path, body string) (*http.Response, []byte, error) {
	r, err := http.NewRequestWithContext(ctx, method, "http://pc"+path, strings.NewReader(body))
	if err != nil {
		return nil, nil, err
	}
	if method == http.MethodPost {
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Herdr-Machine", "1") // Ovis does nothing for a request that any page could make
		r.Header.Set(asked, strconv.FormatInt(time.Now().UnixMilli(), 10))
	}
	res, err := w.RoundTrip(r)
	if err != nil {
		return nil, nil, err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	return res, b, err
}

func (w *way) RoundTrip(r *http.Request) (*http.Response, error) { return w.web.RoundTrip(r) }

// hold returns once the line is dead. Any byte from the PC is a sign of life, also the "got it" for a photo that is on
// its way up a slow line, during which nothing else gets through. It says too whether all was well until somebody ended
// it: what a line still holds that went silent, or a phone that slept, was typed a while ago, and a goodbye would send it.
func (c *line) hold(ctx context.Context, w *way) (well bool, err error) {
	heard, at, asked, greeted := w.Heard(), time.Now(), 0, time.Now()
	last := time.Now().Round(0) // by the clock on the wall, which goes on while the phone sleeps
	greet := func() {
		greeted = time.Now()
		go func() {
			ctx, cancel := context.WithTimeout(ctx, 2*patience)
			defer cancel()
			c.greet(ctx, w)
		}()
	}
	for {
		before := time.Now().Round(0)
		c.phone.mu.Lock()
		changed := c.changed
		c.phone.mu.Unlock()
		select {
		case <-ctx.Done():
			return time.Now().Round(0).Sub(last) < quietAfter+patience, ctx.Err()
		case <-changed: // somebody came back, and wants to know
			if asked == 0 && time.Since(at) > time.Second {
				at = time.Now().Add(-quietAfter)
			}
		case <-w.doubt:
			if asked == 0 {
				time.Sleep(goodbye)
				heard, at = w.Heard(), time.Now().Add(-quietAfter-patience)
			}
		case <-time.After(500 * time.Millisecond):
		}
		if time.Now().Round(0).Sub(before) > stoodStill {
			return false, errors.New("the phone slept")
		}
		if n := w.Heard(); n != heard {
			heard, at, asked, last = n, time.Now(), 0, time.Now().Round(0)
			if time.Since(greeted) > greetEvery {
				greet()
			}
			continue
		}
		quiet := time.Since(at)
		if quiet > quietAfter+2*patience {
			return false, errors.New("the PC went silent")
		}
		if quiet >= quietAfter+time.Duration(asked)*patience {
			asked = int((quiet-quietAfter)/patience) + 1
			greet()
		}
	}
}

// watch looks which way the packets go, which also makes both ends look for a direct one: every second at first.
func (c *line) watch(ctx context.Context, w *way) {
	for began := time.Now(); ctx.Err() == nil; {
		asked, cancel := context.WithTimeout(ctx, 2*time.Second)
		path, ms, err := w.Path(asked)
		cancel()
		if err == nil {
			c.showWhile(w, state{Phase: "connected", Path: path, Ms: ms.Milliseconds()})
		}
		wait := time.Second
		if path != "relay" && err == nil || time.Since(began) > 30*time.Second {
			wait = 10 * time.Second
		}
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
	}
}

// unsent is why a request did not leave the phone.
type unsent struct{ error }

// RoundTrip sends a request over the line that stands, or waits a while for one: it goes up once or not at all.
func (c *line) RoundTrip(r *http.Request) (*http.Response, error) {
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	var w *way
	if err := c.until(ctx, func() bool { w = c.way; return w != nil }); err != nil {
		return nil, unsent{err}
	}
	if at, err := strconv.ParseInt(r.Header.Get(asked), 10, 64); err == nil {
		r = r.Clone(r.Context())
		r.Header.Set(tunnel.Until, strconv.FormatInt(at+tooLate.Milliseconds()+w.ahead.Load(), 10))
	}
	var sent atomic.Bool
	hears := &httptrace.ClientTrace{WroteHeaders: func() { sent.Store(true) }}
	res, err := w.RoundTrip(r.WithContext(httptrace.WithClientTrace(r.Context(), hears)))
	if err != nil && !sent.Load() {
		err = unsent{err}
	}
	return res, err
}

// page is a line as the page asks over it. What does something on the PC does not wait for a line: the page still has
// it, and may let somebody take it back.
type page struct{ *line }

func (c page) RoundTrip(r *http.Request) (*http.Response, error) {
	c.phone.mu.Lock()
	stands := c.way != nil
	c.phone.mu.Unlock()
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		if at, err := strconv.ParseInt(r.Header.Get(asked), 10, 64); !stands || err == nil && time.Since(time.UnixMilli(at)) > late {
			return nil, unsent{errors.New("no line stood when it was asked for")}
		}
	}
	return c.line.RoundTrip(r)
}

// Open says that the page wants to reach a PC, and gives its State. What comes after the door is the path on the PC.
func (p *Ways) Open(pc string) (string, error) {
	one, err := p.find(pc)
	if err != nil {
		return "", err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if _, err := one.door.at(); err != nil {
		return "", err
	}
	one.open = true
	one.touchLocked()
	return one.sayLocked(), nil
}

// Close says that the page does not want to reach it any more.
func (p *Ways) Close(pc string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if one := p.lines[pc]; one != nil {
		one.open = false
		one.touchLocked()
	}
}

// CloseAll says that the page that wanted them is gone.
func (p *Ways) CloseAll() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, one := range p.lines {
		one.open = false
		one.touchLocked()
	}
}

// Again makes the line to a PC anew, where somebody does not want to wait.
func (p *Ways) Again(pc string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if one := p.lines[pc]; one != nil && one.way == nil {
		one.anewLocked()
	}
}

// State is what the Listener last heard of a PC.
func (p *Ways) State(pc string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if one := p.lines[pc]; one != nil {
		return one.sayLocked()
	}
	return `{"phase":"off"}`
}

func (c *line) sayLocked() string {
	s := c.state
	if c.open {
		s.Door, _ = c.door.at()
	}
	b, _ := json.Marshal(s)
	return string(b)
}

// File gives an address for one file or picture of a PC, as path says it, and for nothing else.
func (p *Ways) File(pc, path string) (string, error) {
	one, err := p.find(pc)
	if err != nil {
		return "", err
	}
	return one.files.file(path)
}

// Send posts body to the PC with this id without the page, as for an answer from the lock screen, and gives the status
// that it answers with: 0 where it never heard of it, and -1 where nobody knows. Until the time is over it tries again
// what the PC never heard of, and nothing else.
func (p *Ways) Send(server, path, body string, seconds int) int {
	all := p.of(server)
	want := func(n int) {
		p.mu.Lock()
		defer p.mu.Unlock()
		for _, one := range all {
			one.asks += n
			one.touchLocked()
		}
	}
	want(1)
	defer want(-1)
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(seconds)*time.Second)
	defer cancel()
	refused, none := map[*line]bool{}, 0
	for len(all) > 0 {
		one := p.standing(all, refused)
		if one != nil {
			tried, cancel := context.WithTimeout(ctx, 2*patience)
			res, _, err := ask(tried, one, http.MethodPost, path, body)
			cancel()
			switch left := (unsent{}); {
			case err == nil && res.StatusCode == http.StatusForbidden && len(refused) < len(all)-1:
				refused[one], none = true, res.StatusCode // this pairing may only watch, and another one may do it
				continue
			case err == nil && !slices.Contains([]int{http.StatusBadGateway, http.StatusServiceUnavailable}, res.StatusCode):
				return res.StatusCode
			case !errors.As(err, &left) && (err != nil || res.Header.Get(tunnel.Down) != "unsent"):
				return -1
			}
		}
		select {
		case <-ctx.Done():
			return none
		case <-time.After(100 * time.Millisecond):
		}
	}
	return 0
}

// standing is the first of them whose line stands, without those that refused.
func (p *Ways) standing(all []*line, refused map[*line]bool) *line {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, one := range all {
		if one.way != nil && !refused[one] {
			return one
		}
	}
	return nil
}

// Has says whether there is a way to the PC with this id.
func (p *Ways) Has(server string) bool { return len(p.of(server)) > 0 }

// of are the lines to the PC with this id: one for each time that the phone was paired with it.
func (p *Ways) of(server string) (all []*line) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, id := range slices.Sorted(maps.Keys(p.lines)) {
		if is, _, _ := strings.Cut(id, "."); is == server && len(p.lines[id].kept.Addresses) > 0 {
			all = append(all, p.lines[id])
		}
	}
	return all
}
