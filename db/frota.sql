BEGIN;
CREATE SCHEMA IF NOT EXISTS previna_frota;
CREATE TABLE IF NOT EXISTS previna_frota.trips (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vehicle text NOT NULL, driver text NOT NULL, destination text NOT NULL,
  token text NOT NULL UNIQUE,
  started double precision NOT NULL,
  ended double precision,
  route jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS current_vehicle ON previna_frota.trips(vehicle) WHERE ended IS NULL;
CREATE TABLE IF NOT EXISTS previna_frota.points (
  trip integer NOT NULL REFERENCES previna_frota.trips(id), id uuid NOT NULL,
  at double precision NOT NULL, lat double precision NOT NULL, lng double precision NOT NULL,
  accuracy double precision NOT NULL, speed double precision,
  PRIMARY KEY (trip, id)
);
CREATE INDEX IF NOT EXISTS point_time ON previna_frota.points(trip, at DESC, id DESC);
CREATE TABLE IF NOT EXISTS previna_frota.events (
  trip integer NOT NULL REFERENCES previna_frota.trips(id),
  stage text NOT NULL, at double precision NOT NULL,
  PRIMARY KEY (trip,stage)
);
COMMIT;
