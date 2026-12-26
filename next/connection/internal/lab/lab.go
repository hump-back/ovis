// Package lab has what the tests of both ends need.
package lab

import (
	"crypto/sha256"
	"crypto/tls"
	"fmt"
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"tailscale.com/tstest/integration"
	"tailscale.com/types/logger"
)

// Relay is a relay on this machine. Its lines can be made to go dead without an end, as when a router has forgotten them.
type Relay struct {
	Name string
	Slow atomic.Int64 // so many bytes a second come out of it on each line; 0 for as fast as it can

	mu  sync.Mutex
	all []*bool
}

func NewRelay(t *testing.T) *Relay {
	at := here()
	node := integration.RunDERPAndSTUN(t, logger.Discard, at).Regions[1].Nodes[0]
	behind := net.JoinHostPort(at, fmt.Sprint(node.DERPPort))
	c, err := tls.Dial("tcp", behind, &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		t.Fatal(err)
	}
	cert := sha256.Sum256(c.ConnectionState().PeerCertificates[0].Raw)
	c.Close()
	in, err := net.Listen("tcp", at+":0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { in.Close() })
	r := &Relay{Name: fmt.Sprintf("https://%s?stun=%d&cert=sha256-raw:%x", in.Addr(), node.STUNPort, cert)}
	go func() {
		for {
			a, err := in.Accept()
			if err != nil {
				return
			}
			b, err := net.Dial("tcp", behind)
			if err != nil {
				a.Close()
				continue
			}
			dead := new(bool)
			r.mu.Lock()
			r.all = append(r.all, dead)
			r.mu.Unlock()
			for _, way := range [][2]net.Conn{{a, b}, {b, a}} {
				go func() {
					defer way[0].Close()
					defer way[1].Close()
					for b := make([]byte, 32<<10); ; {
						n, err := way[0].Read(b)
						r.mu.Lock()
						forgotten := *dead
						r.mu.Unlock()
						if err != nil {
							return
						}
						if !forgotten {
							way[1].Write(b[:n])
						}
						if slow := r.Slow.Load(); slow > 0 && way[1] == a {
							time.Sleep(time.Duration(n) * time.Second / time.Duration(slow))
						}
					}
				}()
			}
		}
	}()
	return r
}

// here is the address that this machine goes out with: a line from 127.0.0.1 counts as one from a network that is gone,
// and is closed without a look at whether it is dead.
func here() string {
	c, err := net.Dial("udp4", "192.0.2.1:9") // sends nothing
	if err != nil {
		return "127.0.0.1"
	}
	defer c.Close()
	return c.LocalAddr().(*net.UDPAddr).IP.String()
}

// Forget makes the lines that stand now go dead. New ones work.
func (r *Relay) Forget() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, dead := range r.all {
		*dead = true
	}
}
