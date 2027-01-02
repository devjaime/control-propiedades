"use client";

import { useEffect, useRef, useState } from "react";
import { TourScene, type MoveKey, type TourMode } from "@/lib/tour/scene";
import type { Improvement, Spot, TourLayout, TourRoom } from "@/lib/tour/types";

export type FocusRequest = { spot?: Spot; room?: TourRoom; nonce: number };

const controls: Array<{ key: MoveKey; label: string; symbol: string }> = [
  { key: "forward", label: "Avanzar", symbol: "↑" }, { key: "left", label: "Ir a la izquierda", symbol: "←" },
  { key: "back", label: "Retroceder", symbol: "↓" }, { key: "right", label: "Ir a la derecha", symbol: "→" },
];

export function TourStage({ layout, improvements, selected, draft, placing, mode, floor, roof, focus, onPickSpot, onPickImprovement, onRoomChange }: {
  layout: TourLayout; improvements: Improvement[]; selected: string; draft: Spot | null; placing: boolean;
  mode: TourMode; floor: number; roof: boolean; focus: FocusRequest | null;
  onPickSpot: (spot: Spot) => void; onPickImprovement: (id: string) => void; onRoomChange: (room: TourRoom | undefined) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const scene = useRef<TourScene | null>(null);
  const callbacks = useRef({ onPickSpot, onPickImprovement, onRoomChange });
  const [failed, setFailed] = useState(false);

  useEffect(() => { callbacks.current = { onPickSpot, onPickImprovement, onRoomChange }; });
  useEffect(() => {
    if (!container.current) return;
    try {
      scene.current = new TourScene(container.current, {
        onPickSpot: (spot) => callbacks.current.onPickSpot(spot),
        onPickImprovement: (id) => callbacks.current.onPickImprovement(id),
        onRoomChange: (room) => callbacks.current.onRoomChange(room),
      });
    } catch {
      // El navegador no ofrece WebGL: la lista y el presupuesto siguen disponibles.
      queueMicrotask(() => setFailed(true));
    }
    return () => { scene.current?.dispose(); scene.current = null; };
  }, []);
  useEffect(() => { scene.current?.setLayout(layout); }, [layout]);
  useEffect(() => { scene.current?.setImprovements(improvements, selected, draft); }, [improvements, selected, draft]);
  useEffect(() => { scene.current?.setPlacing(placing); }, [placing]);
  useEffect(() => { scene.current?.setRoof(roof); }, [roof]);
  useEffect(() => { scene.current?.setView(mode, floor); }, [mode, floor]);
  useEffect(() => {
    if (focus?.spot) scene.current?.focus(focus.spot);
    else if (focus?.room) scene.current?.goToRoom(focus.room);
  }, [focus]);

  return <>
    <div className="tour-canvas" ref={container} role="img" aria-label="Modelo 3D de la propiedad" />
    {failed ? <p className="tour-failed">Este navegador no puede mostrar gráficos 3D. Puedes seguir usando la lista de mejoras.</p> : null}
    {mode === "walk" && !failed ? <div className="tour-pad">{controls.map(({ key, label, symbol }) => <button key={key} type="button" aria-label={label} className={`pad-${key}`}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); scene.current?.hold(key, true); }}
      onPointerUp={() => scene.current?.hold(key, false)} onPointerCancel={() => scene.current?.hold(key, false)}
      onLostPointerCapture={() => scene.current?.hold(key, false)} onContextMenu={(event) => event.preventDefault()}>{symbol}</button>)}</div> : null}
  </>;
}
