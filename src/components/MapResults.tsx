import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { MapPlaceResult } from "../types/search";

interface MapResultsProps {
  places: MapPlaceResult[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function MapResults({ places, selectedId, onSelect }: MapResultsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [23.8103, 90.4125],
      zoom: 4,
      scrollWheelZoom: true,
    });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(map);
    markersLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    if (places.length === 0) return;

    const bounds: L.LatLngExpression[] = [];
    for (const p of places) {
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
      const isSelected = p.placeId === selectedId;
      const marker = L.circleMarker([p.lat, p.lon], {
        radius: isSelected ? 10 : 7,
        color: isSelected ? "#ec4899" : "#06b6d4",
        weight: 2.5,
        fillColor: isSelected ? "#8b5cf6" : "#3b82f6",
        fillOpacity: 0.88,
      });
      marker.bindTooltip(p.name, { direction: "top", offset: [0, -8] });
      marker.on("click", () => onSelect(p.placeId));
      marker.addTo(layer);
      bounds.push([p.lat, p.lon]);
    }

    if (selectedId) {
      const target = places.find((p) => p.placeId === selectedId);
      if (target) {
        map.setView([target.lat, target.lon], Math.max(map.getZoom(), 12), { animate: true });
        return;
      }
    }

    if (bounds.length === 1) {
      map.setView(bounds[0], 12);
    } else if (bounds.length > 1) {
      map.fitBounds(L.latLngBounds(bounds), { padding: [36, 36], maxZoom: 13 });
    }
  }, [places, selectedId, onSelect]);

  return (
    <div
      ref={containerRef}
      className="iq-card h-[460px] w-full rounded-2xl overflow-hidden bg-blue-100/50 dark:bg-slate-900"
      aria-label="Interactive OpenStreetMap viewer"
    />
  );
}
