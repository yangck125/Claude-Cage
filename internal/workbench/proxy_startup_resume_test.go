package workbench

import (
	"context"
	"sync/atomic"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
	"github.com/Lee-xeo/Claude-Cage/internal/managedproxy"
)

func TestResumeProxyOnStartupStartsStoppedAppliedCore(t *testing.T) {
	s := testServer(t)
	s.safety.monitorError = proxyNotReadyReason
	oldValidate, oldStart, oldStop, oldRunning := validateProxyCore, startProxyCore, stopProxyCore, proxyCoreRunning
	t.Cleanup(func() {
		validateProxyCore, startProxyCore, stopProxyCore, proxyCoreRunning = oldValidate, oldStart, oldStop, oldRunning
	})
	validateProxyCore = func(context.Context, string, managedproxy.Store) error { return nil }
	stopProxyCore = func(string) error { return nil }
	proxyCoreRunning = func(context.Context, string, managedproxy.Store) bool { return false }
	var starts atomic.Int32
	startProxyCore = func(context.Context, string, managedproxy.Store) error {
		starts.Add(1)
		return nil
	}

	s.resumeProxyOnStartup(t.Context())
	job := awaitJobIdle(t, &s.jobs)
	if job.Kind != "proxy-network" || job.Error != "" {
		t.Fatalf("unexpected startup proxy job: %+v", job)
	}
	if starts.Load() != 1 {
		t.Fatalf("startProxyCore called %d times, want 1", starts.Load())
	}
	cfg, err := loadConfig(s.configPath)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ProxyRevision == "test-revision" {
		t.Fatal("proxy revision was not rotated on startup resume")
	}
	if s.safety.monitorError != "" {
		t.Fatalf("stale monitorError survived startup resume: %q", s.safety.monitorError)
	}
	if s.vmRunning() {
		t.Fatal("startup proxy resume started the stopped environment")
	}
}

func TestResumeProxyOnStartupSyncsRunningEnvironmentGate(t *testing.T) {
	s, gate := interfaceMonitorServer(t)
	oldValidate, oldStart, oldStop, oldRunning := validateProxyCore, startProxyCore, stopProxyCore, proxyCoreRunning
	t.Cleanup(func() {
		validateProxyCore, startProxyCore, stopProxyCore, proxyCoreRunning = oldValidate, oldStart, oldStop, oldRunning
	})
	validateProxyCore = func(context.Context, string, managedproxy.Store) error { return nil }
	stopProxyCore = func(string) error { return nil }
	proxyCoreRunning = func(context.Context, string, managedproxy.Store) bool { return false }
	var starts atomic.Int32
	startProxyCore = func(context.Context, string, managedproxy.Store) error {
		starts.Add(1)
		return nil
	}
	before, err := loadConfig(s.configPath)
	if err != nil {
		t.Fatal(err)
	}

	s.resumeProxyOnStartup(t.Context())
	job := awaitJobIdle(t, &s.jobs)
	if job.Kind != "proxy-network" {
		t.Fatalf("expected proxy-network job, got %+v", job)
	}
	if starts.Load() != 1 {
		t.Fatalf("startProxyCore called %d times, want 1", starts.Load())
	}
	after, err := loadConfig(s.configPath)
	if err != nil {
		t.Fatal(err)
	}
	if after.ProxyRevision == before.ProxyRevision {
		t.Fatal("proxy revision did not update")
	}
	status := gate.Status()
	// Without a live guest SSH endpoint in this fixture, runSafetyCheck fails
	// closed while keeping the synced revision and closed gate intact.
	if status.Mode != cage.GateClosed || status.Configuration != after.Fingerprint() {
		t.Fatalf("gate was not synced behind a closed gate: mode=%s cfg=%s want=%s", status.Mode, status.Configuration, after.Fingerprint())
	}
}

func TestResumeProxyOnStartupSkipsPausedRunningOrUnapplied(t *testing.T) {
	cases := []struct {
		name  string
		setup func(t *testing.T, s *Server)
		run   bool
	}{
		{
			name: "network paused",
			setup: func(t *testing.T, s *Server) {
				s.networkPaused = true
			},
		},
		{
			name: "core already running",
			run:  true,
		},
		{
			name: "unapplied proxy",
			setup: func(t *testing.T, s *Server) {
				cfg, err := loadConfig(s.configPath)
				if err != nil {
					t.Fatal(err)
				}
				cfg.ProxyRevision = "stale-revision"
				if err := writePrivate(s.configPath, cfg); err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			name: "storage recovery required",
			setup: func(t *testing.T, s *Server) {
				s.storageRecoveryError = "storage broken"
			},
		},
		{
			name: "guest update required",
			setup: func(t *testing.T, s *Server) {
				s.guestUpdateRequired = true
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			if tc.setup != nil {
				tc.setup(t, s)
			}
			oldValidate, oldStart, oldStop, oldRunning := validateProxyCore, startProxyCore, stopProxyCore, proxyCoreRunning
			t.Cleanup(func() {
				validateProxyCore, startProxyCore, stopProxyCore, proxyCoreRunning = oldValidate, oldStart, oldStop, oldRunning
			})
			validateProxyCore = func(context.Context, string, managedproxy.Store) error { return nil }
			stopProxyCore = func(string) error { return nil }
			proxyCoreRunning = func(context.Context, string, managedproxy.Store) bool { return tc.run }
			var starts atomic.Int32
			startProxyCore = func(context.Context, string, managedproxy.Store) error {
				starts.Add(1)
				return nil
			}

			s.resumeProxyOnStartup(t.Context())
			job := awaitJobIdle(t, &s.jobs)
			if starts.Load() != 0 {
				t.Fatalf("startProxyCore called %d times, want 0 (job=%+v)", starts.Load(), job)
			}
		})
	}
}
