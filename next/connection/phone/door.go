package phone

import (
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"ovis.sh/connection/tunnel"
)

// asked is a header in which the page says when, in ms as Date.now() has it, it asked for what does something. A browser
// opens only six connections to one place and keeps a request back while they are taken, also until the line is there
// again: it is not to be done that much later. What has left the phone may still take longer than that, up to tooLate.
const asked, late, tooLate = "X-Ovis-Way-Asked", 3 * time.Second, 10 * time.Second

const mostFiles = 500

// door is where the page asks one PC, or where it gets the PC's files, each on a port of its own: a browser opens only
// six connections to one, and an answer does not wait behind six pictures. Every program on the phone can come to it,
// so it opens only to a path that begins with a secret which the page alone was told, or with one for a single file:
// what is shown of that file may read its own address.
type door struct {
	origin string
	pass   string
	proxy  http.Handler
	server *http.Server

	mu     sync.Mutex
	in     *guarded
	port   int
	files  map[string]*url.URL
	order  []string
	closed bool
}

func newDoor(origin string, to http.RoundTripper) *door {
	d := &door{origin: origin, pass: rand.Text(), files: map[string]*url.URL{}}
	d.proxy = &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(&url.URL{Scheme: "http", Host: "pc"})
			r.Out.URL.RawQuery = r.In.URL.RawQuery
			r.Out.Header.Del("Cookie") // those of 127.0.0.1 are of whatever else the phone has there
		},
		Transport:     to,
		FlushInterval: -1,
		ErrorLog:      log.New(io.Discard, "", 0),
		ModifyResponse: func(r *http.Response) error {
			r.Header.Del("Set-Cookie")
			d.shares(r.Header)
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			// never a closed connection: a browser would send the request again by itself
			d.shares(w.Header())
			w.Header().Set(tunnel.Down, "unsure")
			if errors.As(err, new(unsent)) {
				w.Header().Set(tunnel.Down, "unsent")
			}
			w.WriteHeader(http.StatusBadGateway)
		},
	}
	d.server = &http.Server{Handler: d, ReadHeaderTimeout: 20 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
	return d
}

// shares lets the page read an answer: to the browser this door is another site.
func (d *door) shares(h http.Header) {
	h.Set("Access-Control-Allow-Origin", d.origin)
	h.Set("Access-Control-Expose-Headers", "*")
	h.Set("Cross-Origin-Resource-Policy", "cross-origin")
	h.Add("Vary", "Origin")
}

func (d *door) at() (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.in == nil {
		if err := d.listenLocked(); err != nil {
			return "", err
		}
	}
	return fmt.Sprintf("http://127.0.0.1:%d/%s", d.port, d.pass), nil
}

// guarded says who has come to it.
type guarded struct {
	net.Listener
	came chan string
}

func (g *guarded) Accept() (net.Conn, error) {
	c, err := g.Listener.Accept()
	if err == nil {
		select {
		case g.came <- c.RemoteAddr().String():
		default:
		}
	}
	return c, err
}

func (d *door) listenLocked() error {
	in, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", d.port))
	if err != nil {
		return err
	}
	d.in, d.port = &guarded{in, make(chan string, 100)}, in.Addr().(*net.TCPAddr).Port
	go d.server.Serve(d.in)
	return nil
}

// again opens the door anew where the system has shut it, as an iPhone does to an app that sleeps: at the same place, or
// at another where some other program has taken that. It has another secret then, for the page may have told that program
// the one before. The page has to hear of it.
func (d *door) again() {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.in == nil || d.closed || d.oursLocked() {
		return
	}
	d.in.Close()
	d.pass = rand.Text()
	if d.listenLocked() != nil {
		d.port, d.files, d.order = 0, map[string]*url.URL{}, nil
		d.listenLocked()
	}
}

// oursLocked says whether it is this door that opens there.
func (d *door) oursLocked() bool {
	for len(d.in.came) > 0 {
		<-d.in.came
	}
	c, err := net.DialTimeout("tcp", d.in.Addr().String(), time.Second)
	if err != nil {
		return false
	}
	defer c.Close()
	for late := time.After(time.Second); ; {
		select {
		case who := <-d.in.came:
			if who == c.LocalAddr().String() {
				return true
			}
		case <-late:
			return false
		}
	}
}

func (d *door) close() {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.closed = true
	d.server.Close()
}

func (d *door) file(path string) (string, error) {
	to, err := url.ParseRequestURI(path)
	if err != nil {
		return "", err
	}
	at, err := d.at()
	if err != nil {
		return "", err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	name := rand.Text()
	for had, of := range d.files { // one that is drawn anew stays where it is
		if *of == *to {
			name = had
			d.order = slices.DeleteFunc(d.order, func(o string) bool { return o == had })
		}
	}
	d.files[name] = to
	if d.order = append(d.order, name); len(d.order) > mostFiles {
		delete(d.files, d.order[0])
		d.order = d.order[1:]
	}
	return strings.TrimSuffix(at, d.pass) + name, nil
}

func (d *door) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	first, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	d.mu.Lock()
	file, pass, host := d.files[first], d.pass, fmt.Sprintf("127.0.0.1:%d", d.port)
	d.mu.Unlock()
	from := r.Header.Get("Origin") // which a browser puts on all that the page asks here, and no other page can write; a program has none
	switch {
	case r.Host != host:
	case file != nil && (r.Method == http.MethodGet || r.Method == http.MethodHead):
		one := r.Clone(r.Context())
		one.URL = file
		d.proxy.ServeHTTP(w, one)
		return
	case subtle.ConstantTimeCompare([]byte(first), []byte(pass)) == 1 && from == d.origin:
		if r.Method == http.MethodOptions {
			d.shares(w.Header())
			w.Header().Set("Access-Control-Allow-Methods", "*")
			w.Header().Set("Access-Control-Allow-Headers", "*")
			w.Header().Set("Access-Control-Allow-Private-Network", "true")
			w.Header().Set("Access-Control-Max-Age", "7200")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		http.StripPrefix("/"+pass, d.proxy).ServeHTTP(w, r)
		return
	}
	w.WriteHeader(http.StatusNotFound)
}
