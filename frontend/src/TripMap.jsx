import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

const validPoint = pair => pair.length === 2 && pair.every(value => value.trim() !== '') &&
  pair.map(Number).every((value, index) => Number.isFinite(value) && Math.abs(value) <= (index ? 180 : 85))

export default function TripMap({ pickup, destination, routes, selected, trackingRide, onPoint }) {
  const element = useRef(null)
  const map = useRef(null)
  const layer = useRef(null)

  useEffect(() => {
    const instance = L.map(element.current).setView([12.975, 77.62], 12)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(instance)
    map.current = instance
    layer.current = L.layerGroup().addTo(instance)
    return () => instance.remove()
  }, [])

  useEffect(() => {
    const instance = map.current
    const click = ({ latlng }) => onPoint([latlng.lat.toFixed(5), latlng.wrap().lng.toFixed(5)])
    instance.on('click', click)
    return () => instance.off('click', click)
  }, [onPoint])

  useEffect(() => {
    const group = layer.current.clearLayers()
    const sorted = routes.filter(route => route.id !== selected)
    const active = routes.find(route => route.id === selected)
    if (active) sorted.push(active)
    for (const route of sorted) {
      L.geoJSON(route.geometry, {
        style: { color: route.id === selected ? '#065ccf' : '#526e8a', weight: route.id === selected ? 6 : 4 },
      }).addTo(group).bindTooltip('Route ' + route.id)
    }
    for (const [coordinates, label, color] of [
      [pickup, 'Pickup', '#137153'], [destination, 'Destination', '#a9422e'],
    ]) {
      if (validPoint(coordinates)) {
        L.circleMarker(coordinates.map(Number), { radius: 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 })
          .addTo(group).bindTooltip(label)
      }
    }
  }, [pickup, destination, routes, selected])

  useEffect(() => {
    if (routes.length === 0) return
    const bounds = L.geoJSON(routes.map(route => route.geometry)).getBounds()
    if (bounds.isValid()) map.current.fitBounds(bounds, { padding: [30, 30], maxZoom: 16 })
  }, [routes])

  useEffect(() => {
    if (trackingRide && routes.length === 0) {
      map.current.fitBounds([trackingRide.trip.pickup, trackingRide.trip.destination], {
        padding: [30, 30], maxZoom: 16,
      })
    }
  }, [trackingRide, routes])

  return <div ref={element} className="map" aria-label="Trip map" />
}
