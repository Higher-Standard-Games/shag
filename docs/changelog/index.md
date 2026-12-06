# Changelog

All notable changes to this project are documented in version-specific files.

## Versions

| Version | Date | Summary |
|---------|------|---------|
| [v1.1.0](./v1.1.0.md) | unreleased | Living changelog for the 1.1.0 release |
| [v1.0.6](./v1.0.6.md) | Dec 4, 2026 | Highlight reels open and close on the Washiki Washoi logo over a blurred, muffled picture; reels with a ragdoll chase export; the itch.io build goes out with EU's deploy; map loads skip a GPU readback per surface |
| [v1.0.5](./v1.0.5.md) | Nov 22, 2026 | Dependency security update: `npm audit` from 61 findings to 21, none in what players or servers run; Electron 45; vite-node runs scripts outside the tree again |
| [v1.0.4](./v1.0.4.md) | Nov 22, 2026 | Dropped weapons fall as rigid bodies thrown on the server, the same for every player and demo, and hold still in a paused demo or highlight reel; map weapons land the same way; demo format v9 |
| [v1.0.3](./v1.0.3.md) | Nov 21, 2026 | Home, the lobby's new first page: Quick play, Campaign and Play online as three big cards; `npm run itch:push` for the itch.io builds |
| [v1.0.2](./v1.0.2.md) | Nov 20, 2026 | itch.io build: the ✕ that leaves the full-window game moves to the top-left corner, as in demo playback |
| [v1.0.1](./v1.0.1.md) | Nov 20, 2026 | Washoi on itch.io: a hosted browser build with a region picker and login tokens; room codes and Join lobby via invite in every client; the welcome guide's Your account step |
| [v1.0.0](./v1.0.0.md) | Nov 20, 2026 | The first full release: the release candidate with gold Washoi mouse cursors in the menus, lobby, settings, demo viewer and editor |
| [v1.0.0-rc.1](./v1.0.0-rc.1.md) | Nov 19, 2026 | First release candidate: the campaign (eight operations and Survival), bots seated by the lobby and playing Search & Destroy as a team, anticheat with spectator delay, bans and reports, the privacy notice, dm5 visibility, and a fresh demo archive for 1.0 |
| [v1.0.0-beta.12.2](./v1.0.0-beta.12.2.md) | Nov 14, 2026 | Point release: bots turn round when blocked, in a fight too; they time their own armor takes and check the major item spots in passing |
| [v1.0.0-beta.12.1](./v1.0.0-beta.12.1.md) | Nov 14, 2026 | Point release: background music for full-match videos, the chosen song followed by the game's shuffled playlist |
| [v1.0.0-beta.12](./v1.0.0-beta.12.md) | Nov 14, 2026 | Four new maps (DM16, DM17, DM18, Amphi3) with fog volumes, shootable buttons and map particles; full-match video export with the game HUD; victory dances and kill taunts; a skill menu on Add bot; bots that hear, hunt, learn the map and the opponent, strafe-jump, and play Search & Destroy as a team with holds and cover peeking; demo playback with the followed player's frags and the Tab scoreboard |
| [v1.0.0-beta.11](./v1.0.0-beta.11.md) | Nov 12, 2026 | One leaderboard per mode that counts every match, public, private and against bots, with bots at fixed strengths by difficulty; native match settings no longer open behind the lobby |
| [v1.0.0-beta.10.1](./v1.0.0-beta.10.1.md) | Nov 12, 2026 | Point release: free-for-all matches run their full ten minutes, with no score limit |
| [v1.0.0-beta.10](./v1.0.0-beta.10.md) | Nov 12, 2026 | Bots that move more like players: route lines planned clear of walls, steadier views, shooting only once aimed, weapon swaps after slow shots and better item runs; a score-ordered FFA result screen, r_wireframe again, and a Windows installer and Linux AppImage for the native client |
| [v1.0.0-beta.9.1](./v1.0.0-beta.9.1.md) | Nov 11, 2026 | Point release: third-person weapons no longer go missing in demos and highlights, video export and a second demo no longer time out loading the map, and a welcome guide styled as a wizard |
| [v1.0.0-beta.9](./v1.0.0-beta.9.md) | Nov 10, 2026 | Five player bodies with matching voices, a random enemy model and white enemies, packaged item models with a spinning Quad, timeouts, rejoining a played seat with its score, map gametype keys on items, gun size, the new app icon, and bot routes on DM1 and DM3 |
| [v1.0.0-beta.8](./v1.0.0-beta.8.md) | Nov 8, 2026 | Browser highlight video export with OST music, smooth local Voltaic beams, DM1/DM3 and refreshed DM5/DM7, animated shaders, door decals and jumppad fixes |
| [v1.0.0-beta.7](./v1.0.0-beta.7.md) | Nov 7, 2026 | Next-spawn loadout changes, continuous Voltaic audio, visible reload cues, lightweight slide dust, and gameplay, bot, console and manual fixes |
| [v1.0.0-beta.6](./v1.0.0-beta.6.md) | Nov 6, 2026 | Controller support with shared-menu navigation, Xbox-style presets and remapping, stick tuning and safe input handoffs |
| [v1.0.0-beta.5](./v1.0.0-beta.5.md) | Nov 4, 2026 | Touch controls with aim assist and gyro while firing, input devices shown on the scoreboard, and native-client lobby, demos, downloads and match settings |
| [v1.0.0-beta.4](./v1.0.0-beta.4.md) | Nov 4, 2026 | Fights stay smooth on WebGPU: no garbage-collection stalls or explosion re-uploads (frames over 50 ms on a full duel from 11 to none), weapons, players and pickups reused instead of rebuilt, no shaders compiled mid-match; health bubbles taken at full health, a splashing blade blast, and gentler, separate explosion and hit shake |
| [v1.0.0-beta.3](./v1.0.0-beta.3.md) | Nov 3, 2026 | WebGPU is the default renderer, falling back to WebGL2, and replays whole recorded frames (177 against 94 fps on a dm11 FFA demo); first weapon pickups and hits no longer stall, a Renderer setting, and screen shake can be turned off |
| [v1.0.0-beta.2](./v1.0.0-beta.2.md) | Nov 3, 2026 | Faster WebGPU: the static map replays its recorded draws (18–25% more frames on recorded fights), KTX2 textures stay compressed on WebGPU, and projectile trails make less garbage |
| [v1.0.0-beta](./v1.0.0-beta.md) | Nov 2, 2026 | First beta: new maps Amphi2, Depot, Shepas and Courtyard, bot routes for every pool map, smoother Firefox and faster rendering in fights, skies facing the right way, an Ultralow preset, a new soundtrack song and faster strafing |
| [v1.0.0-alpha.9.1](./v1.0.0-alpha.9.1.md) | Oct 30, 2026 | Bugfix release: raw mouse input in Chrome and Edge, without Windows pointer acceleration |
| [v1.0.0-alpha.9](./v1.0.0-alpha.9.md) | Oct 29, 2026 | New maps Washoi DM14 and DM7, bots aiming down sights, spectators seeing sights and the watched Voltaic beam from the gun, Escape and click while spectating, and shader fixes for additive layers and terrain rocks |
| [v1.0.0-alpha.8](./v1.0.0-alpha.8.md) | Oct 28, 2026 | Weapon model tuning (Electrobolt sight and glow, Plasma Gun barrels, Grenade Launcher drum, Machinegun bolt), aimed Electrobolt fire, hints for new players, server-matched weapon drops and `map` for every player |
| [v1.0.0-alpha.7](./v1.0.0-alpha.7.md) | Oct 27, 2026 | Fewer map draws through texture arrays, WebGPU render bundles and pipeline warm-up, smooth match starts on water maps, lighter HUD, ragdoll and skin updates, and less camera shake |
| [v1.0.0-alpha.6](./v1.0.0-alpha.6.md) | Oct 26, 2026 | Less renderer work on WebGL2 and WebGPU, reliable projectile model preparation, spawn facing, coloured gibs and bot blade fixes |
| [v1.0.0-alpha.5](./v1.0.0-alpha.5.md) | Oct 25, 2026 | Reliable asset loading and shader warmup, smaller map and weapon downloads, and demo playback fixes |
| [v1.0.0-alpha.4](./v1.0.0-alpha.4.md) | Oct 25, 2026 | Shared background downloads, persistent asset caching, slow-loading recovery and preloaded map reflections |
| [v1.0.0-alpha.3](./v1.0.0-alpha.3.md) | Oct 24, 2026 | Rendering performance, loading and lobby polish, engine/game separation and independent regional deployment |
| [v1.0.0-alpha.2](./v1.0.0-alpha.2.md) | Oct 23, 2026 | Bot hotfix: responsive hearing and pursuit, running and crouchslides, stuck-route recovery and upper-floor Duel control |
| [v1.0.0-alpha](./v1.0.0-alpha.md) | Oct 23, 2026 | Alpha review and playtest fixes, bots that see, hear, chat and dodge, account settings sync, highlight scenes and trick jumps, account deletion and terms, SHAGGED .map import, performance and per-map texture downloads |
| [v0.9.36](./v0.9.36.md) | Oct 19, 2026 | Netcode: no more teleporting back on a busy or slow connection |
| [v0.9.35](./v0.9.35.md) | Oct 19, 2026 | Package download progress; low frame rates and stalled links no longer warp the player; performance and input fixes |
| [v0.9.34](./v0.9.34.md) | Oct 19, 2026 | Mouse input: fire and aim no longer lost on cancelled pointer events; a notice when the mouse is not captured |
| [v0.9.33](./v0.9.33.md) | Oct 19, 2026 | Production builds keep developer mode off |
| [v0.9.32](./v0.9.32.md) | Oct 18, 2026 | Washoi ALPHA naming, Amphi1 and S&D1 map packages, KTX2 normal-map fix, inline BSP geometry and lightmap fixes, bots hold defend areas |
| [v0.9.31](./v0.9.31.md) | Oct 17, 2026 | Less collision tracing, ramp and ledge fixes, fence and teleporter shaders, Arc Blade visuals and lunges, Keyboard Lock in fullscreen |
| [v0.9.30](./v0.9.30.md) | Oct 16, 2026 | Warfork shader and lighting compatibility: impact light, autosprite2, cable cutouts, lamp cones, layered model materials |
| [v0.9.29](./v0.9.29.md) | Oct 14, 2026 | Demos and spectating through the player's own eyes (demo format v5), rated bot games, team chat and mute, manuals refreshed |
| [v0.9.28](./v0.9.28.md) | Oct 12, 2026 | Bots take the Red Armor by wall jump, item values per mode, Duel item timing, game servers start in about a second |
| [v0.9.27](./v0.9.27.md) | Oct 10, 2026 | Offline renderer benchmarks, GPU weather and WebGPU bundles, SHAGGED maps from scripts and AI agents, bots navigate and play S&D |
| [v0.9.26](./v0.9.26.md) | Oct 9, 2026 | Head hits on hitscan weapons, faster and smaller snapshots, fixed server tick rate, weapon switching fixes |
| [v0.9.25](./v0.9.25.md) | Oct 4, 2026 | Amphi round rules, SHAGGED playtest delivery and compiler defaults, procedural pickup art, weapon and frag presentation |
| [v0.9.24](./v0.9.24.md) | Oct 2, 2026 | Manual checked against the code, renderer lifecycle and WebGPU audit, bots fight in Deathmatch, demos record inputs, drop-in to running matches |
| [v0.9.23](./v0.9.23.md) | Sep 22, 2026 | Lifts and movers, lag-compensated hit registration, snapshot baselines and replay, ladders |
| [v0.9.22](./v0.9.22.md) | Sep 10, 2026 | Engine-owned quality-scalable water, swimming, reactive splashes, cached room reflections and soft player reflections |
| [v0.9.21](./v0.9.21.md) | Aug 6, 2026 | Search & Destroy (bomb/defuse rounds, loadouts, bot directives), Quad Damage, first-person spectating, lobby team selection, collision + root-motion fixes, both manuals rewritten |
| [v0.9.20](./v0.9.20.md) | Jul 23, 2026 | Procedural weapon/pickup effects, post-match polish, and map-learning bot movement foundation |
| [v0.9.19](./v0.9.19.md) | Jul 18, 2026 | v0.9.18 QA audit work orders — truthful CLI/headless exit codes, protocol + lobby lifecycle suites, one server timing contract |
| [v0.9.18](./v0.9.18.md) | Jul 15, 2026 | In-game chat, post-game screen + single-match servers, demo player recorded-tick playback, smarter bots, HUD/pickup/death-cam polish |
| [v0.9.17](./v0.9.17.md) | Jul 10, 2026 | Fall damage tuning, Washoi UI rollout, blade drop leak fix, teleporters and jumppads |
| [v0.9.16](./v0.9.16.md) | May 31, 2026 | Server-authoritative pickups (fixes "ghost weapons") + plate-armor/health systems; server tick-rate fix (was half real-time); armor absorption fix; Warsow template/celshade shader fixes; SweepCollisionBackend coverage; weapon balance retune |
| [v0.9.15](./v0.9.15.md) | May 20, 2026 | Matrix #56 closed (server-backed `map` via lobby dev-spawn) + #11 closed (BinaryProtocol narrowing); SHAG manual accuracy pass + three new guides; Washiki Washoi manual stood up |
| [v0.9.14](./v0.9.14.md) | May 19, 2026 | Engine QA continuation — fps console commands + ConnectingOverlay + LobbyPanel relocated/decoupled (matrix #8 closed); noImplicitAnyLet finished; SpawnValidator smoke coverage; ServiceLocator dispose resilience |
| [v0.9.13](./v0.9.13.md) | May 19, 2026 | FPS settings redesign, BSP mesh builder split, engine QA pass (Pickup split, lifecycle/leak fixes, type+lint cleanup, investigation doc) |
| [v0.9.12](./v0.9.12.md) | Apr 14, 2026 | Warsow deluxe materials, demo cinematic pipeline, protocol/movement test lock-down (150 tests) |
| [v0.9.11](./v0.9.11.md) | Mar 23, 2026 | Award system and event feed, damage indicators and pain shake, framerate-independent physics, bot fixes |
| [v0.9.10](./v0.9.10.md) | Mar 18, 2026 | Remote player animations and weapons, movement state sync, barrel sub-models on dropped weapons |
| [v0.9.9](./v0.9.9.md) | Mar 17, 2026 | Weapon pickup reliability, tab recovery, the blade, per-weapon speed, keybinds |
| [v0.9.8](./v0.9.8.md) | Mar 3, 2026 | Remote player 3D models, crouch state over the wire, wall-jump collision desync fix |
| [v0.9.7](./v0.9.7.md) | Feb 24, 2026 | Team gametypes, music system, spectator system, central input actions with keybinding labels |
| [v0.9.6](./v0.9.6.md) | Feb 23, 2026 | Washiki HUD overhaul + performance optimization pass (47 items across loading, collision, rendering) |
| [v0.9.5](./v0.9.5.md) | Feb 22, 2026 | V2 network client, movement refinements |
| [v0.9.4](./v0.9.4.md) | Feb 21, 2026 | Network prediction improvements |
| [v0.9.3](./v0.9.3.md) | Feb 19, 2026 | Client-side prediction and collision |
| [v0.9.2](./v0.9.2.md) | Feb 17, 2026 | Movement techniques and fast movement debugging |
| [v0.9.1](./v0.9.1.md) | Feb 15, 2026 | Warsow weapons & COD-style pickup system (2-weapon limit, F-key pickup, HUD prompt) |
| [v0.9.0](./v0.9.0.md) | Jan 31, 2026 | Next-Gen Server Architecture - Deterministic simulation, multi-rate ticks, client prediction |
| [v0.8.25](./v0.8.25.md) | Jan 28, 2026 | Server architecture research and collision debugging |
| [v0.8.24](./v0.8.24.md) | Jan 20, 2026 | Lightgrid recovery and model lighting |
| [v0.8.23](./v0.8.23.md) | Jan 18, 2026 | Muzzle flash tuning and weapon effects |
| [v0.8.22](./v0.8.22.md) | Jan 15, 2026 | Movement enhancements (sprint, speed vars) |
| [v0.8.21](./v0.8.21.md) | Jan 14, 2026 | FBSP lightgrid support |
| [v0.8.20](./v0.8.20.md) | Jan 13, 2026 | Model lighting and lightgrid debugging |
| [v0.8.19](./v0.8.19.md) | Jan 12, 2026 | Advanced movement techniques |
| [v0.8.17](./v0.8.17.md) | Jan 11, 2026 | Weapon view model system |
| [v0.8.16](./v0.8.16.md) | Jan 9, 2026 | GamePaths Refactor & Build-Time Game Selection |
| [v0.8.15](./v0.8.15.md) | Jan 9, 2026 | Cvar System & Engine Refactoring |
| [v0.8.14](./v0.8.14.md) | Jan 8, 2026 | Documentation & Console Improvements |
| [v0.8.13](./v0.8.13.md) | Jan 7, 2026 | Bug fixes (camera, render vars, skybox) |
| [v0.8.12](./v0.8.12.md) | Jan 6, 2026 | Tree-shaking optimization (-58% bundle) |
| [v0.8.10](./v0.8.10.md) | Jan 5, 2026 | Graphical fixes & console search |
| [v0.8.9](./v0.8.9.md) | Jan 5, 2026 | PK3 indexing & BSP fog volumes |
| [v0.8.8](./v0.8.8.md) | Jan 4, 2026 | Sky shader support |
| [v0.8.7](./v0.8.7.md) | Jan 4, 2026 | Q3 shader tcMod animations |
| [v0.8.6](./v0.8.6.md) | Jan 3, 2026 | NodeMaterial glow overlay |
| [v0.8.5](./v0.8.5.md) | Jan 3, 2026 | Fullbright lamp shaders |
| [v0.8.4](./v0.8.4.md) | Jan 3, 2026 | BSP PK3 loading |
| [v0.8.3](./v0.8.3.md) | Jan 2, 2026 | BSP texture loading improvements |
| [v0.8.2](./v0.8.2.md) | Jan 2, 2026 | BSP lightmap support |
| [v0.8.1](./v0.8.1.md) | Jan 2, 2026 | BSP rendering improvements |
| [v0.8.0](./v0.8.0.md) | Jan 2, 2026 | BSP file support |
| [v0.7.1](./v0.7.1.md) | Jan 2, 2026 | HUD system improvements |
| [v0.7.0](./v0.7.0.md) | Jan 1, 2026 | Generic HUD framework |
| [v0.6.1](./v0.6.1.md) | Jan 1, 2026 | Loading screen smoke effect - dreamy colored puffs |
| [v0.6.0](./v0.6.0.md) | Jan 1, 2026 | InputSystem - centralized input handling with action-based queries |
| [v0.5.1](./v0.5.1.md) | Jan 1, 2026 | Documentation cleanup - game-agnostic engine docs |
| [v0.5.0](./v0.5.0.md) | Jan 1, 2026 | Camera system refactoring with swappable controllers |
| [v0.4.2](./v0.4.2.md) | Jan 1, 2026 | Electron desktop support for Windows/Linux |
| [v0.4.1](./v0.4.1.md) | Jan 1, 2026 | UI CSS refactoring: centralized styles in UIStyles.ts |
| [v0.4.0](./v0.4.0.md) | Jan 1, 2026 | Mobile optimization: Service Locator, GPU instancing, quality detection |
| [v0.3.1](./v0.3.1.md) | Dec 28, 2025 | TypeDoc API documentation with SHAG theme |
| [v0.3.0](./v0.3.0.md) | Dec 28, 2025 | Plant pipeline fixes and console improvements |
| [v0.2.1](./v0.2.1.md) | Dec 28, 2025 | SHAG Engine branding and new logo |
| [v0.2.0](./v0.2.0.md) | Dec 28, 2025 | UI Scaling System and Generic HUD Framework |
| [v0.1.3](./v0.1.3.md) | Dec 25, 2025 | Android mobile UI improvements and touch fixes |
| [v0.1.2](./v0.1.2.md) | Dec 25, 2025 | UI fixes and map indicator leak prevention |
| [v0.1.1](./v0.1.1.md) | Dec 25, 2025 | Camera and weather fixes |
| [v0.1.0](./v0.1.0.md) | Dec 24, 2025 | Map transitions, camera system, indicator scoping |

## Format

Each changelog follows this structure:

- **Summary** - Brief description of the release
- **Major Features** - Significant new functionality
- **Features** - New features and enhancements
- **Fixes** - Bug fixes
- **Documentation** - Documentation updates
- **Technical** - Internal/developer-facing changes
