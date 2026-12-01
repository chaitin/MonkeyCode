package host

import (
	"strings"
	"testing"
)

func TestDeviceZoneUpdatesShareInitPipe(t *testing.T) {
	reader := NewReader(strings.NewReader(`{"type":"init","token":"test","device":{"timezone":"Asia/Shanghai"}}
{"type":"timezone","timezone":"Asia/Tokyo"}
{"type":"timezone","timezone":"Invalid/Zone"}
`))
	boot, err := ReadInit(reader)
	if err != nil {
		t.Fatal(err)
	}
	var zone DeviceZone
	zone.Set(boot.Device.Timezone)
	if zone.Name() != "Asia/Shanghai" {
		t.Fatal(zone.Name())
	}
	zone.ReadUpdates(reader)
	if zone.Name() != "Asia/Tokyo" {
		t.Fatal(zone.Name())
	}
}
