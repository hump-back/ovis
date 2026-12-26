package tunnel

import (
	"context"
	"net"
	"sync"
	"time"

	"github.com/tailscale/tailcat"
	"tailscale.com/derp/derphttp"
	"tailscale.com/net/netmon"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

const port = 80 // inside the tunnel, where nothing else is

// PC is a PC that can be reached over one relay, and directly where the networks let it.
type PC struct {
	Relay string // where it is, as relayAt says it

	server *tailcat.Server
	in     net.Listener
	region *tailcfg.DERPRegion
	asker  key.NodePrivate // this PC, when it asks itself through the relay
	heard  chan struct{}

	mu   sync.Mutex
	line *derphttp.Client
}

// Listen puts a PC on a relay. Its address stays the same as long as secret, shared and relay do, that of a free relay
// also only until its operator changes something there. Allow is asked about every key that wants in; whom it refuses
// gets no answer at all. It may be asked again and again.
func Listen(ctx context.Context, secret, shared Secret, relay string, allow func(Key) bool) (*PC, error) {
	region, relay, err := relayAt(ctx, relay)
	if err != nil {
		return nil, err
	}
	p := &PC{Relay: relay, region: region, asker: key.NewNode(), heard: make(chan struct{}, 1)}
	asker := p.asker.Public()
	p.server = &tailcat.Server{
		Key: secret.private(), PresharedKey: tailcat.PresharedKey(shared), Region: region, Logf: logger.Discard,
		AllowClient: func(k key.NodePublic) bool {
			if k == asker {
				select {
				case p.heard <- struct{}{}:
				default:
				}
				return false
			}
			return allow(k.Raw32())
		},
	}
	if p.in, err = p.server.Listen(ctx, "tcp", ":80"); err != nil {
		p.server.Close()
		return nil, err
	}
	return p, nil
}

// Address is what a phone dials. It is a secret: with it and a key that is allowed one gets in.
func (p *PC) Address() string { return string(p.server.TailcatAddr()) }

// Accept waits for the next connection and says whose it is. The tunnel has proved that; nothing a phone sends can
// change it.
func (p *PC) Accept() (net.Conn, Key, error) {
	for {
		c, err := p.in.Accept()
		if err != nil {
			return nil, Key{}, err
		}
		if k, ok := p.server.PeerKey(c.RemoteAddr()); ok {
			return c, k.Raw32(), nil
		}
		c.Close() // dropped in this very moment
	}
}

// Drop ends the tunnel to a key. Allow has to refuse it already, or it comes back within a second.
func (p *PC) Drop(k Key) { p.server.DisconnectClient(k.public()) }

// Asks says whether the relay can be reached, and whether it still brings this PC what is sent to it. A line to a relay
// can be dead for minutes without an error (the PC slept, a router forgot it), and then no phone gets in.
func (p *PC) Asks(ctx context.Context) (relay, itself bool) {
	select {
	case <-p.heard: // of an earlier question
	default:
	}
	question := tailcat.EncodeMeowPing(p.asker.Public(), tailcat.DiscoPublicForNode(p.asker).DiscoPublic)
	for range 2 { // the line that asks may be the dead one
		line := p.asking()
		ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		if line.Connect(ctx) != nil || line.Send(p.server.Key.Public(), question) != nil || line.Ping(ctx) != nil {
			p.hangUp(line)
			continue
		}
		select {
		case <-p.heard:
			return true, true
		case <-time.After(2 * time.Second):
			return true, false
		}
	}
	return false, false
}

func (p *PC) asking() *derphttp.Client {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.line == nil {
		line := derphttp.NewRegionClient(p.asker, logger.Discard, netmon.NewStatic(), func() *tailcfg.DERPRegion { return p.region })
		p.line = line
		go func() { // whoever listens hears that a ping was answered
			for {
				if _, err := line.Recv(); err != nil {
					p.hangUp(line)
					return
				}
			}
		}()
	}
	return p.line
}

func (p *PC) hangUp(line *derphttp.Client) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.line == line {
		p.line = nil
	}
	line.Close()
}

// Brought counts the bytes that phones have sent over the relay.
func (p *PC) Brought() int64 { return received(p.server, true) }

// Renew looks at the line to the relay and makes a new one if it is dead. Phones that are connected directly stay. It
// also finds out anew where this PC is, for those that look for a direct way.
func (p *PC) Renew() {
	sock := inside(p.server).MagicSock.Get()
	sock.Rebind()
	sock.ReSTUN("renew")
}

// Close says goodbye to whoever is connected, so that phones look for the PC again at once.
func (p *PC) Close() {
	p.mu.Lock()
	if p.line != nil {
		p.line.Close()
	}
	p.mu.Unlock()
	goodbye, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	p.server.DrainTCP(goodbye)
	p.server.Close()
}
