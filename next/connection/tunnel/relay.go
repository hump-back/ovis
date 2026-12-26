package tunnel

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"github.com/tailscale/tailcat"
	"tailscale.com/tailcfg"
)

// relayAt finds the relay that a setting names: "https://relay.example.com" (also with a port, "?stun=3478" and, for a
// certificate it signed itself, "&cert=sha256-raw:…"), or "free" for the nearest that Tailcat offers. Of "free" it also
// says which one it took ("free:5"), so that the PC stays where its phones look for it. Where that one is not offered any
// more it takes another.
func relayAt(ctx context.Context, name string) (*tailcfg.DERPRegion, string, error) {
	if free, ok := strings.CutPrefix(name, "free"); ok {
		all, err := tailcat.FetchDERPMap(ctx)
		if err != nil {
			return nil, "", err
		}
		n, _ := strconv.Atoi(strings.TrimPrefix(free, ":"))
		region := all.Regions[tailcfg.DERPRegionID(n)]
		if region == nil {
			nearest, err := tailcat.PickBestRegion(ctx, all)
			if err != nil {
				return nil, "", err
			}
			if region = all.Regions[nearest]; region == nil {
				return nil, "", errors.New("none of the free relays answers")
			}
		}
		return region, fmt.Sprintf("free:%d", region.RegionID), nil
	}
	u, err := url.Parse(name)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" {
		return nil, "", fmt.Errorf("not a relay: %q", name)
	}
	node := &tailcfg.DERPNode{Name: "1a", RegionID: 1, HostName: u.Hostname(), CertName: u.Query().Get("cert")}
	for port, text := range map[*int]string{&node.DERPPort: u.Port(), &node.STUNPort: u.Query().Get("stun")} {
		if text == "" {
			continue
		}
		if *port, err = strconv.Atoi(text); err != nil {
			return nil, "", fmt.Errorf("not a relay: %q", name)
		}
	}
	return &tailcfg.DERPRegion{RegionID: 1, RegionCode: "ovis", Nodes: []*tailcfg.DERPNode{node}}, name, nil
}
