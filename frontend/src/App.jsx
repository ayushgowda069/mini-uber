import { useCallback, useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import TripMap from './TripMap.jsx'
import './App.css'

const apiOrigin = import.meta.env.VITE_API_URL || 'http://localhost:3000'
const statuses = ['requested', 'assigned', 'in_progress', 'completed']
const statusLabels = ['Requested', 'Driver assigned', 'In progress', 'Completed']
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })
const rideKey = 'mini-uber-ride'

async function api(path, body) {
  const options = { signal: AbortSignal.timeout(12000) }
  if (body) Object.assign(options, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  let response
  try {
    response = await fetch(apiOrigin + path, options)
  } catch {
    throw new Error('The API could not be reached. Try again.')
  }
  const data = await response.json()
  if (!response.ok) {
    const error = new Error(data.error || 'Request failed.')
    error.status = response.status
    throw error
  }
  return data
}

function Coordinates({ name, value, onChange }) {
  return (
    <fieldset>
      <legend>{name}</legend>
      <div className="coordinates">
        {['Latitude', 'Longitude'].map((label, index) =>
          <label key={label}>
            {label}
            <input aria-label={name + ' ' + label.toLowerCase()} type="number" required step="any"
              min={index === 0 ? -85 : -180} max={index === 0 ? 85 : 180} value={value[index]}
              onChange={event => onChange(value.map((item, i) => i === index ? event.target.value : item))} />
          </label>
        )}
      </div>
    </fieldset>
  )
}

function App() {
  const [pickup, setPickup] = useState(['12.97160', '77.59460'])
  const [destination, setDestination] = useState(['12.97840', '77.64120'])
  const [pin, setPin] = useState('pickup')
  const [routes, setRoutes] = useState([])
  const [selected, setSelected] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [tracking, setTracking] = useState('')
  const [rideId, setRideId] = useState(() => sessionStorage.getItem(rideKey))
  const [ride, setRide] = useState(null)
  const [connected, setConnected] = useState(false)
  const bookingRequest = useRef(null)
  const selectedRoute = routes.find(route => route.id === selected)

  useEffect(() => {
    if (!rideId) return
    let active = true
    const apply = next => {
      if (!active || next?.id !== rideId) return
      setRide(previous => previous?.id === next.id && previous.version > next.version ? previous : next)
      setTracking('')
    }
    const refresh = async () => {
      try {
        const data = await api('/api/rides/' + rideId)
        apply(data.ride)
      } catch (error) {
        if (!active) return
        if (error.status === 404) {
          sessionStorage.removeItem(rideKey)
          setRideId(null)
          setRide(null)
          setConnected(false)
          setTracking('')
          setError(error.message)
        } else {
          setTracking('Ride status temporarily unavailable. Retrying…')
        }
      }
    }
    const socket = io(apiOrigin)
    socket.on('connect', () => {
      socket.timeout(4000).emit('ride:subscribe', rideId, (error, response) => {
        if (!active) return
        if (error || !response?.ride) {
          setConnected(false)
          void refresh()
          return
        }
        setConnected(true)
        apply(response.ride)
      })
    })
    socket.on('disconnect', () => setConnected(false))
    socket.on('ride:update', apply)
    void refresh()
    const timer = setInterval(refresh, 5000)
    return () => {
      active = false
      clearInterval(timer)
      socket.disconnect()
    }
  }, [rideId])

  function clearRoutes() {
    setRoutes([])
    setSelected(null)
    setError('')
    bookingRequest.current = null
  }

  const placePin = useCallback(coordinates => {
    if (busy || rideId) return
    if (pin === 'pickup') {
      setPickup(coordinates)
      setPin('destination')
    } else {
      setDestination(coordinates)
      setPin('pickup')
    }
    clearRoutes()
  }, [busy, pin, rideId])

  async function compare(event) {
    event.preventDefault()
    clearRoutes()
    setBusy('compare')
    try {
      const data = await api('/api/routes', { pickup: pickup.map(Number), destination: destination.map(Number) })
      setRoutes(data.routes)
      setSelected(data.routes[0].id)
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy('')
    }
  }

  async function book() {
    setError('')
    setBusy('book')
    try {
      if (bookingRequest.current?.quote !== selectedRoute.quote) {
        bookingRequest.current = { quote: selectedRoute.quote, requestId: globalThis.crypto.randomUUID() }
      }
      const { ride } = await api('/api/rides', bookingRequest.current)
      sessionStorage.setItem(rideKey, ride.id)
      setRide(ride)
      setRideId(ride.id)
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy('')
    }
  }

  function newTrip() {
    sessionStorage.removeItem(rideKey)
    setRideId(null)
    setConnected(false)
    setRide(null)
    setTracking('')
    clearRoutes()
  }

  return (
    <main className="shell">
      <header className="masthead">
        <span className="brand">Mini Uber</span>
        <span className="environment">Ride simulator</span>
      </header>
      <div className="workspace">
        <section className="panel">
          <h1>{rideId ? 'Track your ride' : 'Plan your ride'}</h1>
          {!rideId && <>
            <p className="intro">Set your pickup and destination, then compare driving routes and estimated fares.</p>
            <form onSubmit={compare}>
              <fieldset disabled={Boolean(busy)} className="trip-fields">
                <Coordinates name="Pickup" value={pickup} onChange={value => { setPickup(value); clearRoutes() }} />
                <Coordinates name="Destination" value={destination} onChange={value => { setDestination(value); clearRoutes() }} />
                <label className="pin">Next map click sets
                  <select value={pin} onChange={event => setPin(event.target.value)}>
                    <option value="pickup">Pickup</option>
                    <option value="destination">Destination</option>
                  </select>
                </label>
                <button type="submit" className="primary">{busy === 'compare' ? 'Comparing…' : 'Compare routes'}</button>
              </fieldset>
            </form>
            {routes.length > 0 && <fieldset disabled={Boolean(busy)} className="options">
              <legend>Route options</legend>
              {routes.length === 1 && <p>OSRM returned one driving route for this trip.</p>}
              {routes.map((route, index) => <label className="route" key={route.id}>
                <input type="radio" name="route" checked={selected === route.id} onChange={() => setSelected(route.id)} />
                <span><strong>Route {route.id}{index === 0 ? ' · Fastest' : ''}</strong>
                  <small>{(route.distanceMeters / 1000).toFixed(1)} km · {Math.ceil(route.durationSeconds / 60)} min</small>
                </span>
                <strong>{inr.format(route.farePaise / 100)}</strong>
              </label>)}
              <button type="button" className="primary" onClick={book}>{busy === 'book' ? 'Booking…' : 'Book selected route'}</button>
            </fieldset>}
          </>}
          {rideId && <div aria-live="polite">
            <p className="intro">{connected ? 'Live updates connected' : 'Checking for ride updates'}</p>
            {tracking && <p role="status">{tracking}</p>}
            {ride && <>
              <ol className="timeline">
                {statuses.map((status, index) =>
                  <li key={status} aria-current={ride.status === status ? 'step' : undefined}>
                    {statusLabels[index]}
                  </li>
                )}
              </ol>
              <p>Fare estimate <strong>{inr.format(ride.trip.farePaise / 100)}</strong></p>
              {ride.driver && <p>Simulated driver <strong>{ride.driver.name}</strong> · {ride.driver.vehicle} · {ride.driver.plate}</p>}
              <p className="ride-id">Ride ID {ride.id}</p>
              {ride.status === 'completed' && <button className="primary" onClick={newTrip}>Plan another ride</button>}
            </>}
          </div>}
          {error && <p role="alert" className="error">{error}</p>}
        </section>
        <section className="map-panel" aria-label="Map and route preview">
          <TripMap pickup={ride?.trip.pickup.map(String) ?? (rideId ? [] : pickup)}
            destination={ride?.trip.destination.map(String) ?? (rideId ? [] : destination)}
            routes={routes} selected={selected} trackingRide={ride} onPoint={placePin} />
        </section>
      </div>
    </main>
  )
}

export default App
