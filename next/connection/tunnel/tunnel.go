// Package tunnel is the line between a phone and a PC: listen, dial, who is it. Tailcat makes it, and nothing outside
// this folder knows that. Another maker (iroh) would replace this folder and no other.
package tunnel

import (
	"encoding/base64"
	"errors"
	"reflect"

	"go4.org/mem"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsd"
	"tailscale.com/types/key"
)

// Secret is what one end proves itself with, Key is what the other end knows it by.
type (
	Secret [32]byte
	Key    [32]byte
)

var errKey = errors.New("not a key")

func (s Secret) private() key.NodePrivate { return key.NodePrivateFromRaw32(mem.B(s[:])) }
func (s Secret) Key() Key                 { return s.private().Public().Raw32() }
func (s Secret) String() string           { return text(s) }
func (k Key) String() string              { return text(k) }
func (k Key) public() key.NodePublic      { return key.NodePublicFromRaw32(mem.B(k[:])) }

func ParseSecret(s string) (Secret, error) { return parse(s) }
func ParseKey(s string) (Key, error)       { return parse(s) }

func text(b [32]byte) string { return base64.RawURLEncoding.EncodeToString(b[:]) }

func parse(s string) (out [32]byte, err error) {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || len(b) != len(out) {
		return out, errKey
	}
	copy(out[:], b)
	return out, nil
}

// inside gives what a Tailcat server or client runs on. Tailcat has no word for "renew the line to the relay" nor for
// "has anything come from the other end", and both are there underneath. The tests hold this to the pinned version.
func inside(end any) *tsd.System {
	sys := reflect.ValueOf(end).Elem().FieldByName("lb").Elem().FieldByName("sys")
	return (*tsd.System)(sys.Addr().UnsafePointer())
}

// received counts the bytes that came from the other ends, or only from those that are reached over the relay now.
func received(end any, relayed bool) (n int64) {
	var all ipnstate.StatusBuilder
	all.WantPeers = true
	inside(end).Engine.Get().UpdateStatus(&all)
	for _, peer := range all.Status().Peer {
		if !relayed || peer.CurAddr == "" {
			n += peer.RxBytes
		}
	}
	return n
}
