// Package pc is the program that Ovis runs on a PC so that phones reach it from anywhere. It holds the lines to the
// relays, lets in the keys Ovis names and passes what they ask on to Ovis, with the key of who asks. The other way round it
// reaches the PCs that Ovis names, as a phone does (Reaches), each through a door on 127.0.0.1. It keeps nothing: all it
// knows Ovis tells it, and it ends when Ovis does.
package pc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"maps"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"slices"
	"strconv"
	"sync"
	"time"

	"ovis.sh/connection/tunnel"
)

// but in a test
var (
	askEvery   = 15 * time.Second
	longSilent = 20 * time.Second // is a phone that slept or had no network: one that is there greets every 10 s (../phone)
)

const (
	maxFromOne = 200      // connections that one phone may hold
	mostAsked  = 64 << 10 // of what somebody asked for; what is longer is a file
	passHeader = "X-Ovis-Tunnel"
	keyHeader  = "X-Ovis-Tunnel-Key"
)

// told is a line from Ovis. The first says everything, each later one only who may come in now, and which PCs are to be
// reached where that is another list.
type told struct {
	Secret string   `json:"secret"`
	Shared string   `json:"shared"`
	Relays []string `json:"relays"`
	To     string   `json:"to"`   // where Ovis listens for this program, "127.0.0.1:12345"
	Pass   string   `json:"pass"` // what it wants to see there
	Keys   []string `json:"keys"`

	Pcs json.RawMessage `json:"pcs,omitempty"` // as Reaches takes them
}

// Line is what Ovis hears about each relay, all of them whenever one changes.
type Line struct {
	Relay   string `json:"relay"`
	Address string `json:"address"` // "" until it stands
	Up      bool   `json:"up"`      // the relay brings this PC what is sent to it
}

// Pc is what Ovis hears of a PC that it reaches, whenever one of them changes.
type Pc struct {
	Pc        string          `json:"pc"`
	State     json.RawMessage `json:"state"` // as Reaches says it
	Addresses json.RawMessage `json:"addresses"`
}

// Reaches is what reaches other PCs, which is package phone. It tells the function it was made with of each PC that changed.
type Reaches interface {
	Are(pcs string) error
	State(pc string) string
	Addresses(pc string) string
}

type program struct {
	secret, shared tunnel.Secret
	say            func([]Line)
	reaches        Reaches

	mu    sync.Mutex
	keys  map[tunnel.Key]bool
	open  map[tunnel.Key][]*conn
	heard map[tunnel.Key]time.Time
	lines []Line
	pcs   []*tunnel.PC
}

// Run listens to Ovis on in and answers on out until in ends.
func Run(in io.Reader, out io.Writer, reaches func(changed func(pc string)) Reaches) error {
	// However long a line is, it is heard: without it somebody who is out would still come in, and without the program nobody.
	hears := json.NewDecoder(in)
	var first told
	if err := hears.Decode(&first); err != nil {
		return err
	}
	p := &program{open: map[tunnel.Key][]*conn{}, heard: map[tunnel.Key]time.Time{}}
	var says sync.Mutex // so that what is said last is what is so
	p.say = func(l []Line) {
		says.Lock()
		defer says.Unlock()
		json.NewEncoder(out).Encode(map[string]any{"lines": l})
	}
	p.reaches = reaches(func(id string) {
		says.Lock()
		defer says.Unlock()
		json.NewEncoder(out).Encode(Pc{id, json.RawMessage(p.reaches.State(id)), json.RawMessage(p.reaches.Addresses(id))})
	})
	var err, err2 error
	p.secret, err = tunnel.ParseSecret(first.Secret)
	p.shared, err2 = tunnel.ParseSecret(first.Shared)
	if err := errors.Join(err, err2, p.let(first)); err != nil {
		return err
	}
	ctx, stop := context.WithCancel(context.Background())
	defer p.close()
	defer stop()
	web := &http.Server{
		Handler:           p.toOvis(first.To, first.Pass),
		ReadHeaderTimeout: 20 * time.Second,
		// A phone that changes its network leaves its connections behind without a word. The phone itself closes one that
		// it does not use after four minutes.
		IdleTimeout: 5 * time.Minute,
		ConnState:   func(c net.Conn, now http.ConnState) { p.rests(c.(*conn), now == http.StateIdle) },
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return context.WithValue(ctx, whose{}, c.(*conn).key)
		},
		ErrorLog: log.New(io.Discard, "", 0), // a phone that went away is no news
	}
	p.lines, p.pcs = make([]Line, len(first.Relays)), make([]*tunnel.PC, len(first.Relays))
	for i, relay := range first.Relays {
		p.lines[i].Relay = relay
	}
	for i := range p.lines {
		go p.hold(ctx, i, web)
	}
	for {
		var next told
		if err := hears.Decode(&next); err == io.EOF {
			return nil
		} else if err != nil {
			return err
		}
		if err := p.let(next); err != nil {
			return err
		}
	}
}

// let takes the list of who may come in, and throws out who no longer stands on it; and which PCs are to be reached.
func (p *program) let(t told) error {
	if t.Pcs != nil {
		if err := p.reaches.Are(string(t.Pcs)); err != nil {
			return err
		}
	}
	keys := map[tunnel.Key]bool{}
	for _, s := range t.Keys {
		k, err := tunnel.ParseKey(s)
		if err != nil {
			return err
		}
		keys[k] = true
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	before := p.keys
	p.keys = keys
	for k := range before {
		if keys[k] {
			continue
		}
		for _, c := range p.open[k] {
			go c.Close()
		}
		// It asks for nothing more from here on. The tunnel goes a moment later, so that the phone hears of the end.
		time.AfterFunc(300*time.Millisecond, func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			for _, pc := range p.pcs {
				if pc != nil && !p.keys[k] {
					go pc.Drop(k)
				}
			}
		})
	}
	return nil
}

func (p *program) may(k tunnel.Key) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.keys[k]
}

// hold keeps one relay's line for as long as the program runs.
func (p *program) hold(ctx context.Context, i int, web *http.Server) {
	var pc *tunnel.PC
	for wait := time.Second; ; wait = min(2*wait, time.Minute) {
		var err error
		if pc, err = tunnel.Listen(ctx, p.secret, p.shared, p.lines[i].Relay, p.may); err == nil {
			break
		}
		log.Printf("relay %s: %v", p.lines[i].Relay, err)
		if !pause(ctx, wait) {
			return
		}
	}
	p.mu.Lock()
	p.pcs[i], p.lines[i].Relay, p.lines[i].Address = pc, pc.Relay, pc.Address()
	p.mu.Unlock()
	go web.Serve(&listener{pc, p})

	brought, sooner := pc.Brought(), time.Second
	for missed, first := 0, true; ; first = false {
		relay, itself := pc.Asks(ctx)
		// behind a big photo on a slow line the question comes late or not at all, and the line is well
		if n := pc.Brought(); n != brought {
			brought, itself = n, true
		}
		if ctx.Err() != nil {
			return
		}
		p.mu.Lock()
		if first || p.lines[i].Up != itself {
			p.lines[i].Up = itself
			p.say(p.lines) // under the lock, so that what is said goes out in the order it came about
		}
		p.mu.Unlock()
		wait := askEvery
		if itself {
			missed, sooner = 0, time.Second
		} else {
			sooner = min(2*sooner, askEvery)
			wait = min(wait, sooner)
			if relay {
				missed++
			}
		}
		if missed == 2 {
			log.Printf("relay %s: brings nothing any more, connected anew", pc.Relay)
			pc.Renew()
			missed = 0
		}
		slept, ok := nap(ctx, wait)
		if !ok {
			return
		}
		if slept {
			pc.Renew()
		}
	}
}

// nap waits and says whether the PC slept meanwhile: the clock on the wall goes on while it does, the program does not.
func nap(ctx context.Context, d time.Duration) (slept, ok bool) {
	for end := time.Now().Add(d); time.Now().Before(end); {
		before := time.Now().Round(0)
		if !pause(ctx, min(d, time.Second)) {
			return false, false
		}
		if time.Now().Round(0).Sub(before) > 5*time.Second {
			return true, true
		}
	}
	return false, true
}

func pause(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}

func (p *program) close() {
	p.mu.Lock()
	open, pcs := slices.Concat(slices.Collect(maps.Values(p.open))...), slices.Clone(p.pcs)
	p.keys = nil
	p.mu.Unlock()
	for _, c := range open {
		c.Close()
	}
	var all sync.WaitGroup
	for _, pc := range pcs {
		if pc != nil {
			all.Go(pc.Close)
		}
	}
	all.Wait()
}

// listener hands on the connections of who may come in, each with its key.
type listener struct {
	*tunnel.PC
	p *program
}

type conn struct {
	net.Conn
	key  tunnel.Key
	p    *program
	idle bool // no request is on its way; under p.mu
	late bool // under p.mu
	once sync.Once
}

func (c *conn) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	c.p.mu.Lock()
	defer c.p.mu.Unlock()
	if n > 0 {
		c.p.hearsLocked(c.key)
	}
	if c.late {
		return 0, net.ErrClosed
	}
	return n, err
}

// hearsLocked notes that a phone says something. After a long silence all that was open before ends unread: the phone, or
// the network it comes back to, may have held for long what was typed there.
func (p *program) hearsLocked(k tunnel.Key) {
	now := time.Now().Round(0) // the other clock stands still while the PC sleeps
	if last, known := p.heard[k]; known && now.Sub(last) > longSilent {
		for _, c := range p.open[k] {
			c.late = true
			go c.Close()
		}
	}
	p.heard[k] = now
}

func (l *listener) Accept() (net.Conn, error) {
	for {
		c, k, err := l.PC.Accept()
		if err != nil {
			return nil, err
		}
		if mine := (&conn{Conn: c, key: k, p: l.p}); l.p.enter(mine) {
			return mine, nil
		}
		c.Close()
	}
}

func (l *listener) Close() error   { return nil } // the program closes its lines itself
func (l *listener) Addr() net.Addr { return &net.UnixAddr{Name: "tunnel"} }

func (p *program) enter(c *conn) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.keys[c.key] {
		return false
	}
	p.hearsLocked(c.key)
	open := p.open[c.key]
	if len(open) >= maxFromOne {
		// with no idle one it is the oldest of all: a phone that has lost its line leaves connections that never end
		oldest := max(0, slices.IndexFunc(open, func(o *conn) bool { return o.idle }))
		go open[oldest].Close()
		open = slices.Delete(open, oldest, oldest+1)
	}
	p.open[c.key] = append(open, c)
	return true
}

func (p *program) rests(c *conn, idle bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	c.idle = idle
}

func (c *conn) Close() error {
	c.once.Do(func() {
		c.p.mu.Lock()
		defer c.p.mu.Unlock()
		left := slices.DeleteFunc(c.p.open[c.key], func(o *conn) bool { return o == c })
		if c.p.open[c.key] = left; len(left) == 0 {
			delete(c.p.open, c.key)
			delete(c.p.heard, c.key)
		}
	})
	return c.Conn.Close()
}

type whose struct{}

// toOvis passes a request on. Whose it is stands in a header that is written here, over anything the phone wrote there.
func (p *program) toOvis(to, pass string) http.Handler {
	proxy := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(&url.URL{Scheme: "http", Host: to})
			r.Out.URL.RawQuery = r.In.URL.RawQuery // as it was sent, and not as Go would write it
			r.Out.Header.Set(passHeader, pass)
			r.Out.Header.Set(keyHeader, r.In.Context().Value(whose{}).(tunnel.Key).String())
		},
		Transport:     &http.Transport{MaxIdleConnsPerHost: 32, IdleConnTimeout: time.Minute, DisableCompression: true},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			down := "unsure"
			if op := (*net.OpError)(nil); errors.As(err, &op) && op.Op == "dial" {
				down = "unsent"
			}
			w.Header().Set(tunnel.Down, down)
			w.WriteHeader(http.StatusBadGateway)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !p.may(r.Context().Value(whose{}).(tunnel.Key)) { // a connection from before the phone was removed
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if until, err := strconv.ParseInt(r.Header.Get(tunnel.Until), 10, 64); err == nil {
			// its end may come much later than its beginning
			if 0 < r.ContentLength && r.ContentLength <= mostAsked {
				var b []byte
				b, err = io.ReadAll(r.Body)
				r.Body = io.NopCloser(bytes.NewReader(b))
			}
			if err != nil || time.Now().UnixMilli() > until {
				w.Header().Set(tunnel.Down, "unsent")
				w.WriteHeader(http.StatusBadGateway)
				return
			}
		}
		proxy.ServeHTTP(w, r)
	})
}
