package tunnel

import (
	"context"
	"testing"
)

func TestTheNameOfARelaySaysItsPorts(t *testing.T) {
	for name, want := range map[string][2]int{
		"https://relay.example.com":                     {0, 0},
		"https://relay.example.com:8443":                {8443, 0},
		"https://relay.example.com:3478?stun=3478":      {3478, 3478},
		"https://relay.example.com?stun=-1&cert=sha256": {0, -1},
	} {
		region, same, err := relayAt(context.Background(), name)
		if err != nil || same != name {
			t.Fatalf("%s: %q %v", name, same, err)
		}
		if n := region.Nodes[0]; n.HostName != "relay.example.com" || [2]int{n.DERPPort, n.STUNPort} != want {
			t.Errorf("%s: %+v", name, n)
		}
	}
	for _, name := range []string{"", "http://relay.example.com", "https://", "https://relay.example.com?stun=x"} {
		if _, _, err := relayAt(context.Background(), name); err == nil {
			t.Errorf("%q is a relay", name)
		}
	}
}
