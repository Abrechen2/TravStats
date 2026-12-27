# Third-party data and assets

- **Airline logos** — [soaring-symbols](https://github.com/soaring-symbols/soaring-symbols),
  MIT, © 2024 Anh Thang. Vendored under `backend/data/airline-logos/` so a
  self-hosted instance gets logos with no API key and no external request.
  *The logos are the trademarks of the respective airlines. They are shown to
  identify the carrier of a flight (nominative use) and neither TravStats nor
  the asset authors claim any right in them, nor imply any endorsement by or
  affiliation with the airlines.*
- **Airports** — [OurAirports](https://ourairports.com/), public domain.
- **Shipping lanes** — Eurostat *marnet* network, © European Union.
- **Rail stations** — [Trainline stations](https://github.com/trainline-eu/stations),
  ODbL 1.0. A filtered copy (stations with a position that Trainline offers
  in its own search, plus their parents; nine columns) is vendored under
  `backend/data/rail/`, which carries the licence and how it was built. That
  derivative is itself available under the ODbL.
- **Train lookup and traced lines** — [Transitous](https://transitous.org/)
  and the timetables of [its sources](https://transitous.org/sources/), used
  for open-source, non-commercial purposes as its terms ask; German journeys
  can also be looked up through [db-rest](https://v6.db.transport.rest/). Both
  are asked only when a user presses "look the train up", and an admin can
  switch either off.
