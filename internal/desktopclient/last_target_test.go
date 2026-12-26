package desktopclient

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestDesktopGatewaySaveLastTarget(t *testing.T) {
	dir := t.TempDir()
	d := &DesktopGateway{profile: dir}

	d.saveLastTarget(&DesktopTarget{Mode: "local"})
	raw, err := os.ReadFile(filepath.Join(dir, "last-target.json"))
	if err != nil {
		t.Fatalf("read local last-target.json: %v", err)
	}
	var got lastTargetRecord
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("unmarshal local record: %v", err)
	}
	if got.Version != 1 || got.Mode != "local" || got.HostID != "" {
		t.Fatalf("unexpected local record: %+v", got)
	}
}
