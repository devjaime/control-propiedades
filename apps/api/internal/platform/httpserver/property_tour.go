package httpserver

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// El plano se guarda como rectángulos en metros. El navegador genera los muros a partir de ellos.
type tourRoom struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Kind      string  `json:"kind"`
	X         float64 `json:"x"`
	Z         float64 `json:"z"`
	Width     float64 `json:"width"`
	Depth     float64 `json:"depth"`
	WallColor string  `json:"wall_color"`
	Finish    string  `json:"finish"`
}

// Una abertura vive sobre una línea de muro: axis "x" corre a lo ancho con z = at.
type tourOpening struct {
	ID     string  `json:"id"`
	Kind   string  `json:"kind"`
	Axis   string  `json:"axis"`
	At     float64 `json:"at"`
	Center float64 `json:"center"`
	Width  float64 `json:"width"`
}

type tourFloor struct {
	Name     string        `json:"name"`
	Height   float64       `json:"height"`
	Rooms    []tourRoom    `json:"rooms"`
	Openings []tourOpening `json:"openings"`
}

type tourPhoto struct {
	DocumentID string `json:"document_id"`
	RoomID     string `json:"room_id"`
}

type tourPoint struct {
	X float64 `json:"x"`
	Z float64 `json:"z"`
}

type tourGate struct {
	X     float64 `json:"x"`
	Z     float64 `json:"z"`
	Width float64 `json:"width"`
}

// Deslindes del terreno, en orden, para lotes que no son rectangulares.
type tourLot struct {
	Points []tourPoint `json:"points"`
	Gate   *tourGate   `json:"gate"`
}

type tourLayout struct {
	Approximate   bool   `json:"approximate"`
	ExteriorColor string `json:"exterior_color"`
	// Vacío cuando la fachada trasera lleva el mismo color que el resto.
	RearColor string      `json:"rear_color,omitempty"`
	Lot       *tourLot    `json:"lot"`
	Floors    []tourFloor `json:"floors"`
	Photos    []tourPhoto `json:"photos"`
}

var (
	tourRoomKinds      = []string{"living", "kitchen", "bedroom", "bathroom", "hall", "stairs", "storage", "outdoor", "other"}
	tourFinishes       = []string{"ceramic", "wood", "carpet", "concrete", "grass", "soil"}
	tourOpeningKinds   = []string{"door", "window", "glass_door", "passage", "open"}
	tourColorPattern   = regexp.MustCompile(`^#[0-9a-f]{6}$`)
	improvementKinds   = []string{"paint", "flooring", "kitchen", "bathroom", "electrical", "plumbing", "openings", "outdoor", "furniture", "security", "repair", "other"}
	improvementStates  = []string{"idea", "quoted", "approved", "done", "discarded"}
	improvementUrgency = []string{"low", "medium", "high"}
)

func within(value, low, high float64) bool {
	return !math.IsNaN(value) && value >= low && value <= high
}

func validateTourLayout(layout *tourLayout) error {
	if len(layout.Floors) < 1 || len(layout.Floors) > 5 {
		return errors.New("El plano debe tener entre uno y cinco pisos.")
	}
	if !tourColorPattern.MatchString(layout.ExteriorColor) || (layout.RearColor != "" && !tourColorPattern.MatchString(layout.RearColor)) {
		return errors.New("Revisa el color exterior.")
	}
	if lot := layout.Lot; lot != nil {
		valid := len(lot.Points) >= 3 && len(lot.Points) <= 30
		for _, point := range lot.Points {
			valid = valid && within(point.X, -150, 150) && within(point.Z, -150, 150)
		}
		if gate := lot.Gate; gate != nil {
			valid = valid && within(gate.X, -150, 150) && within(gate.Z, -150, 150) && within(gate.Width, 0.5, 20)
		}
		if !valid {
			return errors.New("El terreno debe tener entre 3 y 30 esquinas dentro de 150 metros.")
		}
	}
	rooms := map[string]bool{}
	for floorIndex := range layout.Floors {
		floor := &layout.Floors[floorIndex]
		floor.Name = strings.TrimSpace(floor.Name)
		if floor.Name == "" || len(floor.Name) > 60 || !within(floor.Height, 1.8, 6) {
			return errors.New("Revisa el nombre y la altura de cada piso (entre 1,8 y 6 metros).")
		}
		if len(floor.Rooms) < 1 || len(floor.Rooms) > 40 || len(floor.Openings) > 80 {
			return errors.New("Cada piso debe tener entre uno y cuarenta recintos.")
		}
		for roomIndex := range floor.Rooms {
			room := &floor.Rooms[roomIndex]
			room.Name = strings.TrimSpace(room.Name)
			if room.ID == "" || len(room.ID) > 60 || rooms[room.ID] {
				return errors.New("Cada recinto debe tener un identificador único.")
			}
			rooms[room.ID] = true
			if room.Name == "" || len(room.Name) > 80 || !slices.Contains(tourRoomKinds, room.Kind) ||
				!slices.Contains(tourFinishes, room.Finish) || !tourColorPattern.MatchString(room.WallColor) {
				return errors.New("Revisa el nombre, tipo, piso y color de cada recinto.")
			}
			if !within(room.X, -100, 100) || !within(room.Z, -100, 100) || !within(room.Width, 0.3, 60) || !within(room.Depth, 0.3, 60) {
				return errors.New("Las medidas de «" + room.Name + "» están fuera de rango.")
			}
		}
		for _, opening := range floor.Openings {
			if opening.ID == "" || len(opening.ID) > 60 || !slices.Contains(tourOpeningKinds, opening.Kind) ||
				(opening.Axis != "x" && opening.Axis != "z") || !within(opening.At, -160, 160) ||
				!within(opening.Center, -160, 160) || !within(opening.Width, 0.2, 12) {
				return errors.New("Revisa las puertas y ventanas del plano.")
			}
		}
		if floor.Openings == nil {
			floor.Openings = []tourOpening{}
		}
	}
	if len(layout.Photos) > 400 {
		return errors.New("El recorrido admite hasta 400 fotografías.")
	}
	// Al eliminar un recinto sus fotografías vuelven a quedar sin ubicar.
	photos := make([]tourPhoto, 0, len(layout.Photos))
	seen := map[string]bool{}
	for _, photo := range layout.Photos {
		if len(photo.DocumentID) != 36 {
			return errors.New("Una de las fotografías no es válida.")
		}
		if rooms[photo.RoomID] && !seen[photo.DocumentID] {
			seen[photo.DocumentID] = true
			photos = append(photos, photo)
		}
	}
	layout.Photos = photos
	return nil
}

type improvementInput struct {
	Title                string  `json:"title"`
	Notes                string  `json:"notes"`
	Category             string  `json:"category"`
	Status               string  `json:"status"`
	Priority             string  `json:"priority"`
	EstimatedAmountMinor int64   `json:"estimated_amount_minor"`
	ActualAmountMinor    *int64  `json:"actual_amount_minor"`
	FloorIndex           int     `json:"floor_index"`
	RoomID               string  `json:"room_id"`
	X                    float64 `json:"x"`
	Y                    float64 `json:"y"`
	Z                    float64 `json:"z"`
	Version              int64   `json:"version"`
}

type improvementResponse struct {
	ID                   string    `json:"id"`
	PropertyID           string    `json:"property_id"`
	Title                string    `json:"title"`
	Notes                string    `json:"notes"`
	Category             string    `json:"category"`
	Status               string    `json:"status"`
	Priority             string    `json:"priority"`
	EstimatedAmountMinor int64     `json:"estimated_amount_minor"`
	ActualAmountMinor    *int64    `json:"actual_amount_minor"`
	CurrencyCode         string    `json:"currency_code"`
	FloorIndex           int       `json:"floor_index"`
	RoomID               string    `json:"room_id"`
	X                    float64   `json:"x"`
	Y                    float64   `json:"y"`
	Z                    float64   `json:"z"`
	CreatedAt            time.Time `json:"created_at"`
	UpdatedAt            time.Time `json:"updated_at"`
	Version              int64     `json:"version"`
}

const improvementColumns = `id, property_id, title, notes, category, status, priority, estimated_amount_minor,
	actual_amount_minor, currency_code, floor_index, room_id, position_x, position_y, position_z,
	created_at, updated_at, version`

func scanImprovement(row pgx.Row) (improvementResponse, error) {
	var item improvementResponse
	err := row.Scan(&item.ID, &item.PropertyID, &item.Title, &item.Notes, &item.Category, &item.Status, &item.Priority,
		&item.EstimatedAmountMinor, &item.ActualAmountMinor, &item.CurrencyCode, &item.FloorIndex, &item.RoomID,
		&item.X, &item.Y, &item.Z, &item.CreatedAt, &item.UpdatedAt, &item.Version)
	return item, err
}

func (input *improvementInput) validate() error {
	input.Title = strings.TrimSpace(input.Title)
	input.Notes = strings.TrimSpace(input.Notes)
	if count := len([]rune(input.Title)); count < 3 || count > 200 {
		return errors.New("Describe la mejora con entre 3 y 200 caracteres.")
	}
	if len([]rune(input.Notes)) > 4000 {
		return errors.New("Las notas admiten hasta 4.000 caracteres.")
	}
	if !slices.Contains(improvementKinds, input.Category) || !slices.Contains(improvementStates, input.Status) ||
		!slices.Contains(improvementUrgency, input.Priority) {
		return errors.New("Revisa la categoría, el estado y la prioridad de la mejora.")
	}
	const maximum = 1_000_000_000_000
	if input.EstimatedAmountMinor < 0 || input.EstimatedAmountMinor > maximum ||
		(input.ActualAmountMinor != nil && (*input.ActualAmountMinor < 0 || *input.ActualAmountMinor > maximum)) {
		return errors.New("Revisa los montos de la mejora.")
	}
	if input.FloorIndex < 0 || input.FloorIndex > 9 || len(input.RoomID) > 60 ||
		!within(input.X, -200, 200) || !within(input.Y, -50, 50) || !within(input.Z, -200, 200) {
		return errors.New("La ubicación de la mejora no es válida.")
	}
	return nil
}

func isInvalidUUID(err error) bool {
	var databaseError *pgconn.PgError
	return errors.As(err, &databaseError) && databaseError.Code == "22P02"
}

func (app *application) getPropertyTour(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	propertyID := chi.URLParam(r, "propertyID")
	var layout json.RawMessage
	var version int64
	err := app.db.QueryRow(r.Context(), `
		SELECT tour.layout, COALESCE(tour.version, 0)
		FROM properties p LEFT JOIN property_tours tour ON tour.property_id = p.id
		WHERE p.id = $1 AND p.organization_id = $2
	`, propertyID, person.OrganizationID).Scan(&layout, &version)
	if errors.Is(err, pgx.ErrNoRows) || isInvalidUUID(err) {
		writeError(w, http.StatusNotFound, "property_not_found", "La propiedad no existe.")
		return
	}
	if err != nil {
		app.logger.Error("read property tour", "error", err)
		writeError(w, http.StatusInternalServerError, "tour_read_failed", "No fue posible cargar el recorrido.")
		return
	}
	rows, err := app.db.Query(r.Context(), `SELECT `+improvementColumns+`
		FROM property_improvements WHERE organization_id = $1 AND property_id = $2 ORDER BY created_at, id
	`, person.OrganizationID, propertyID)
	improvements := make([]improvementResponse, 0)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var item improvementResponse
			if item, err = scanImprovement(rows); err != nil {
				break
			}
			improvements = append(improvements, item)
		}
		err = errors.Join(err, rows.Err())
	}
	if err != nil {
		app.logger.Error("read property improvements", "error", err)
		writeError(w, http.StatusInternalServerError, "improvements_read_failed", "No fue posible cargar las mejoras.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"layout": layout, "layout_version": version, "improvements": improvements})
}

func (app *application) savePropertyTour(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	var input struct {
		Layout  tourLayout `json:"layout"`
		Version int64      `json:"version"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := validateTourLayout(&input.Layout); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_layout", err.Error())
		return
	}
	var version int64
	err := pgx.BeginFunc(r.Context(), app.db, func(tx pgx.Tx) error {
		var propertyID string
		if err := tx.QueryRow(r.Context(), `
			SELECT id FROM properties WHERE id = $1 AND organization_id = $2 AND status <> 'archived' FOR UPDATE
		`, chi.URLParam(r, "propertyID"), person.OrganizationID).Scan(&propertyID); err != nil {
			return err
		}
		var previous json.RawMessage
		var current int64
		err := tx.QueryRow(r.Context(), `SELECT layout, version FROM property_tours WHERE property_id = $1`, propertyID).Scan(&previous, &current)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if current != input.Version {
			return errVersionConflict
		}
		if err := tx.QueryRow(r.Context(), `
			INSERT INTO property_tours (property_id, organization_id, layout, updated_by) VALUES ($1, $2, $3, $4)
			ON CONFLICT (property_id) DO UPDATE SET layout = EXCLUDED.layout, updated_by = EXCLUDED.updated_by,
				updated_at = now(), version = property_tours.version + 1
			RETURNING version
		`, propertyID, person.OrganizationID, input.Layout, person.UserID).Scan(&version); err != nil {
			return err
		}
		return audit(r.Context(), tx, person, "property_tour.saved", "property", propertyID, previous, input.Layout)
	})
	if app.writeTourError(w, err, "La propiedad no existe.") {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"layout": input.Layout, "layout_version": version})
}

var errVersionConflict = errors.New("version conflict")

func (app *application) writeTourError(w http.ResponseWriter, err error, notFound string) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, errVersionConflict):
		writeError(w, http.StatusConflict, "version_conflict", "Alguien modificó este recorrido. Recarga la página.")
	case errors.Is(err, pgx.ErrNoRows) || isInvalidUUID(err):
		writeError(w, http.StatusNotFound, "not_found", notFound)
	default:
		app.logger.Error("write property tour", "error", err)
		writeError(w, http.StatusInternalServerError, "tour_write_failed", "No fue posible guardar los cambios.")
	}
	return true
}

func decodeImprovement(w http.ResponseWriter, r *http.Request) (improvementInput, bool) {
	var input improvementInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return input, false
	}
	if err := input.validate(); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_improvement", err.Error())
		return input, false
	}
	return input, true
}

func (app *application) createImprovement(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	input, ok := decodeImprovement(w, r)
	if !ok {
		return
	}
	var item improvementResponse
	err := pgx.BeginFunc(r.Context(), app.db, func(tx pgx.Tx) error {
		var err error
		item, err = scanImprovement(tx.QueryRow(r.Context(), `
			INSERT INTO property_improvements (organization_id, property_id, title, notes, category, status, priority,
				estimated_amount_minor, actual_amount_minor, floor_index, room_id, position_x, position_y, position_z,
				created_by, updated_by)
			SELECT p.organization_id, p.id, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15
			FROM properties p WHERE p.id = $1 AND p.organization_id = $2 AND p.status <> 'archived'
			RETURNING `+improvementColumns,
			chi.URLParam(r, "propertyID"), person.OrganizationID, input.Title, input.Notes, input.Category, input.Status,
			input.Priority, input.EstimatedAmountMinor, input.ActualAmountMinor, input.FloorIndex, input.RoomID,
			input.X, input.Y, input.Z, person.UserID))
		if err != nil {
			return err
		}
		return audit(r.Context(), tx, person, "improvement.created", "property_improvement", item.ID, nil, item)
	})
	if app.writeTourError(w, err, "La propiedad no existe.") {
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"improvement": item})
}

func lockImprovement(r *http.Request, tx pgx.Tx, person principal, version int64) (improvementResponse, error) {
	item, err := scanImprovement(tx.QueryRow(r.Context(), `SELECT `+improvementColumns+`
		FROM property_improvements WHERE id = $1 AND organization_id = $2 FOR UPDATE
	`, chi.URLParam(r, "improvementID"), person.OrganizationID))
	if err == nil && item.Version != version {
		err = errVersionConflict
	}
	return item, err
}

func (app *application) updateImprovement(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	input, ok := decodeImprovement(w, r)
	if !ok {
		return
	}
	var item improvementResponse
	err := pgx.BeginFunc(r.Context(), app.db, func(tx pgx.Tx) error {
		previous, err := lockImprovement(r, tx, person, input.Version)
		if err != nil {
			return err
		}
		item, err = scanImprovement(tx.QueryRow(r.Context(), `
			UPDATE property_improvements SET title = $2, notes = $3, category = $4, status = $5, priority = $6,
				estimated_amount_minor = $7, actual_amount_minor = $8, floor_index = $9, room_id = $10,
				position_x = $11, position_y = $12, position_z = $13, updated_by = $14, updated_at = now(), version = version + 1
			WHERE id = $1 RETURNING `+improvementColumns,
			previous.ID, input.Title, input.Notes, input.Category, input.Status, input.Priority, input.EstimatedAmountMinor,
			input.ActualAmountMinor, input.FloorIndex, input.RoomID, input.X, input.Y, input.Z, person.UserID))
		if err != nil {
			return err
		}
		return audit(r.Context(), tx, person, "improvement.updated", "property_improvement", item.ID, previous, item)
	})
	if app.writeTourError(w, err, "La mejora no existe.") {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"improvement": item})
}

func (app *application) deleteImprovement(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	version, err := strconv.ParseInt(r.URL.Query().Get("version"), 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "Falta la versión de la mejora.")
		return
	}
	err = pgx.BeginFunc(r.Context(), app.db, func(tx pgx.Tx) error {
		previous, err := lockImprovement(r, tx, person, version)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(), `DELETE FROM property_improvements WHERE id = $1`, previous.ID); err != nil {
			return err
		}
		return audit(r.Context(), tx, person, "improvement.deleted", "property_improvement", previous.ID, previous, nil)
	})
	if app.writeTourError(w, err, "La mejora no existe.") {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
