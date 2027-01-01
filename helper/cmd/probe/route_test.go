package main

import (
	"net/netip"
	"strings"
	"testing"
)

func TestOnlyPublicDropsHomeAddresses(t *testing.T) {
	in := "a=mid:0\r\na=candidate:1 1 udp 2130706431 192.168.1.5 5000 typ host\r\n" +
		"a=candidate:2 1 udp 1694498815 203.0.113.9 6000 typ srflx raddr 0.0.0.0 rport 5000\r\n"
	got := onlyPublic(in)
	if strings.Contains(got, "typ host") || !strings.Contains(got, "typ srflx") || !strings.Contains(got, "a=mid:0") {
		t.Fatal(got)
	}
}

func TestPortsDiffer(t *testing.T) {
	a, b := netip.MustParseAddrPort("203.0.113.9:6000"), netip.MustParseAddrPort("203.0.113.9:6001")
	if portsDiffer(a, a) || !portsDiffer(a, b) {
		t.Fatal("wrong comparison")
	}
}
