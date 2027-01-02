package httpserver

import (
	"strings"
	"testing"
)

func sampleLayout() tourLayout {
	return tourLayout{ExteriorColor: "#ffffff", Floors: []tourFloor{{Name: "Primer piso", Height: 2.4, Rooms: []tourRoom{
		{ID: "estar", Name: "Estar", Kind: "living", Width: 4, Depth: 3, WallColor: "#ffffff", Finish: "ceramic"},
	}}}}
}

func TestValidateTourLayout(t *testing.T) {
	document := strings.Repeat("a", 36)
	layout := sampleLayout()
	layout.RearColor = "#c8b899"
	layout.Photos = []tourPhoto{{document, "estar"}, {document, "estar"}, {strings.Repeat("b", 36), "eliminado"}}
	layout.Lot = &tourLot{Points: []tourPoint{{0, 0}, {5, 0}, {5, 8}}, Gate: &tourGate{X: 5, Z: 4, Width: 3}}
	if err := validateTourLayout(&layout); err != nil {
		t.Fatalf("expected a valid layout: %v", err)
	}
	if len(layout.Photos) != 1 || layout.Floors[0].Openings == nil {
		t.Fatalf("expected orphan and repeated photos to be dropped: %+v", layout)
	}

	invalid := map[string]func(*tourLayout){
		"no floors":      func(l *tourLayout) { l.Floors = nil },
		"zero width":     func(l *tourLayout) { l.Floors[0].Rooms[0].Width = 0 },
		"bad color":      func(l *tourLayout) { l.Floors[0].Rooms[0].WallColor = "red" },
		"bad rear color": func(l *tourLayout) { l.RearColor = "beige" },
		"repeated rooms": func(l *tourLayout) { l.Floors[0].Rooms = append(l.Floors[0].Rooms, l.Floors[0].Rooms[0]) },
		"open lot":       func(l *tourLayout) { l.Lot = &tourLot{Points: []tourPoint{{0, 0}, {1, 1}}} },
		"bad opening": func(l *tourLayout) {
			l.Floors[0].Openings = []tourOpening{{ID: "a", Kind: "door", Axis: "y", Width: 1}}
		},
	}
	for name, mutate := range invalid {
		layout := sampleLayout()
		mutate(&layout)
		if validateTourLayout(&layout) == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

func TestValidateImprovement(t *testing.T) {
	valid := improvementInput{Title: " Pintar estar ", Category: "paint", Status: "idea", Priority: "low", EstimatedAmountMinor: 120000}
	if err := valid.validate(); err != nil || valid.Title != "Pintar estar" {
		t.Fatalf("expected a valid trimmed improvement, got %q, %v", valid.Title, err)
	}
	negative := int64(-1)
	for name, mutate := range map[string]func(*improvementInput){
		"short title":     func(i *improvementInput) { i.Title = "ab" },
		"unknown status":  func(i *improvementInput) { i.Status = "paid" },
		"negative budget": func(i *improvementInput) { i.EstimatedAmountMinor = -1 },
		"negative actual": func(i *improvementInput) { i.ActualAmountMinor = &negative },
		"far away":        func(i *improvementInput) { i.X = 1e6 },
	} {
		input := valid
		mutate(&input)
		if input.validate() == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}
