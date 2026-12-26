package tunnel

import (
	"context"
	"net"
	"net/netip"
	"time"

	"github.com/tailscale/tailcat"
	"tailscale.com/net/tsaddr"
	"tailscale.com/types/logger"
)

// Way is a phone's tunnel to one PC. It is never mended: whoever doubts it closes it and dials again with the same
// secret, so there is no half-dead state to know about.
type Way struct {
	client *tailcat.Client
	ends   context.Context
	end    context.CancelFunc
}

// Down stands on an answer that is not Ovis': "unsent" where Ovis has not heard of the request, and "unsure" where the
// line, or Ovis, broke before there was an answer.
const Down = "X-Ovis-Way-Down"

// Until says when, in ms by the clock of the PC, a request is not to be passed on to Ovis any more: a phone without
// network holds what it has sent, and brings it once it has one again.
const Until = "X-Ovis-Way-Until"

func Dial(address string, mine Secret) (*Way, error) {
	if _, err := tailcat.ParseAddr(tailcat.Addr(address)); err != nil {
		return nil, err
	}
	ends, end := context.WithCancel(context.Background())
	return &Way{&tailcat.Client{Server: tailcat.Addr(address), Key: mine.private(), Logf: logger.Discard}, ends, end}, nil
}

// Reach returns when the PC has answered through the relay, which is asked about once: later it says nothing new.
func (w *Way) Reach(ctx context.Context) error {
	_, err := w.client.Ping(ctx)
	return err
}

func (w *Way) Open(ctx context.Context) (net.Conn, error) {
	// one that is asked for just as the tunnel closes would keep it from closing for two minutes
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer context.AfterFunc(w.ends, cancel)()
	return w.client.DialTCPPort(ctx, port)
}

// Goodbye waits until the PC has heard that all connections are closed.
func (w *Way) Goodbye(ctx context.Context) { w.client.DrainTCP(ctx) }

// Heard counts the bytes that have come from the PC, also the small ones that only say "got it". It grows as long as the
// PC is there and something is on its way in either direction. Only after Reach.
func (w *Way) Heard() int64 { return received(w.client, false) }

// Path says how the packets go ("relay", "lan", "tailscale", "internet") and how long there and back takes. Asking also
// makes both ends look for a direct way.
func (w *Way) Path(ctx context.Context) (string, time.Duration, error) {
	r, err := w.client.DiscoPing(ctx)
	if err != nil {
		return "", 0, err
	}
	at, _ := netip.ParseAddrPort(r.Endpoint)
	return kind(at.Addr().Unmap()), time.Duration(r.LatencySeconds * float64(time.Second)), nil
}

func kind(a netip.Addr) string {
	switch {
	case !a.IsValid():
		return "relay"
	case tsaddr.IsTailscaleIP(a):
		return "tailscale"
	case a.IsPrivate(), a.IsLinkLocalUnicast(), a.IsLoopback():
		return "lan"
	}
	return "internet"
}

func (w *Way) Close() {
	w.end()
	w.client.Close()
}
