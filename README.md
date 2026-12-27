<div align="center">

<img src="docs/images/logo.svg" alt="TravStats" width="120" />

# TravStats

**Self-hosted travel logbook for flights, cruises, stays, rail and more, on your own server.**

[![Release](https://img.shields.io/github/v/release/Abrechen2/TravStats?sort=semver)](https://github.com/Abrechen2/TravStats/releases)
[![CI](https://github.com/Abrechen2/TravStats/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Abrechen2/TravStats/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)

[Website](https://travstats.de) ·
[Live demo](https://demo.travstats.de/) ·
[Documentation](https://travstats.de/docs/) ·
[Changelog](CHANGELOG.md) ·
[Discord](https://discord.gg/CRnjB9f78t)

</div>

<p align="center">
  <img src="docs/images/globe.webp" alt="Dashboard with a globe showing flights, cruises, stays and places" width="90%" />
</p>

TravStats turns boarding passes, booking mails and your own entries into one
travel history with maps and statistics. It is built for a household or a small
group (1–10 users). It is a logbook, not a flight tracker: it follows neither
aircraft nor people.

## Features

- **One logbook for every kind of travel:** flights, cruises, stays, rail, bus,
  ferries, rental cars, road trips, tours and places, with documents, costs and
  photos, grouped into trips.
- **Import instead of typing:** boarding passes (QR, PDF417, OCR), booking mails,
  PDFs and spreadsheets. Everything arrives as a proposal you confirm.
- **Maps and statistics:** a globe and 2D maps, year reviews, a passport page and
  more than 350 achievements. Days are counted in the local time of the place you
  were in.
- **TravTrack, an optional location history:** recorded by the phone app, OwnTracks
  or Overland, or imported from GPX files, Google Timeline or Dawarich, with privacy
  zones.
- **Yours to keep:** sharing only with consent, encrypted scheduled backups, a REST
  API and an [MCP server](packages/travstats-mcp) for AI assistants.

A [Companion app](https://travstats.de/docs/user-guide/companion-app/) for iPhone
and Android is in beta. It records on the road and uploads to your server.

<table>
  <tr>
    <td width="50%"><img src="docs/images/trips.webp" alt="Trip page with flights and a cruise" /></td>
    <td width="50%"><img src="docs/images/stats.webp" alt="Statistics across all kinds of travel, compared with the previous year" /></td>
  </tr>
  <tr>
    <td align="center"><sub>A trip with everything that belongs to it</sub></td>
    <td align="center"><sub>Statistics across all kinds of travel</sub></td>
  </tr>
</table>

## Install

You need Docker with Compose. The only value you set is a database password.

```bash
curl -O https://raw.githubusercontent.com/Abrechen2/TravStats/main/docker-compose.prod.yml
echo "DB_PASSWORD=$(openssl rand -base64 32)" > .env
docker compose -f docker-compose.prod.yml up -d
```

Open `http://localhost:3000/setup` and follow the wizard. Full guide:
[Installation](https://travstats.de/docs/getting-started/installation/).

**Unraid:** install `travstats-db` and then `TravStats` from Community Apps; see
[TravStats on Unraid](docs/unraid/README.md).

**Update:** save a backup, then run

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

The server takes a database snapshot before it migrates to a new version. Save the
[recovery key](https://travstats.de/docs/operations/recovery-key/): without it no
backup can be read after the server is lost.

| Image tag | Points to |
|---|---|
| `:latest`, `:stable` | The newest stable release |
| `:X.Y.Z` | One fixed release |
| `:rc-latest` | The newest release candidate, for testers |

Images are on GHCR (`ghcr.io/abrechen2/travstats`) and
[Docker Hub](https://hub.docker.com/r/abrechen2/travstats). Stable releases run on
amd64 and arm64, release candidates on amd64 only.

Behind a reverse proxy or CDN, **never cache `/api/`**; the reasons and the
settings are in [Running TravStats](docs/operations.md#behind-a-reverse-proxy-or-cdn),
with all environment variables.

## Good to know

- PostgreSQL with PostGIS is required; the compose file brings it along.
- There is no SSO, OIDC or LDAP. Accounts are created by invitation.
- Reading booking mails with a local language model (Ollama) is optional and needs
  a machine with a GPU to be useful.
- Unfinished features sit behind a [beta switch](https://travstats.de/docs/operations/beta-features/).
- This is a one-person project, and fixes move at that pace.

## Privacy and security

Your data stays in your own database, and the project receives none of it unless
you opt in to anonymous usage statistics. Accounts, paid services and anything that
reads personal data stay off until you switch them on. Public data the app needs,
such as map tiles, airport data and airline logos, comes from outside services by
default; each one can be switched off in the admin area.

Whoever runs the server is responsible for the data on it. Details:
[Privacy and responsibility](https://travstats.de/docs/sources-and-automation/privacy-and-responsibility/).
Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## More

- [API quick start](docs/api-quickstart.md) and [API documentation](https://travstats.de/docs/api/)
- [Plugin template](packages/travstats-plugin-template) and [parser templates](https://github.com/Abrechen2/travstats-templates)
- [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Issues](https://github.com/Abrechen2/TravStats/issues)
- [Support the project](https://www.paypal.com/donate?hosted_button_id=HW9MPYVURCT42)

## License

[AGPL-3.0-or-later](LICENSE). If you run a modified version as a service, you must
offer its source code to the users. Data and assets from others:
[Third-party data and assets](docs/third-party.md).

A project by [`<abrechen2 />`](https://www.abrechen2.de/en/)
