# Camera system

`CameraSystem` owns the active Babylon camera and swaps reusable camera controllers.

Mouse button actions consume pointer events as well as compatibility mouse
events, so Babylon cancelling `pointerdown` does not disable fire or aim.
Button chords and releases outside the canvas are tracked without repeating
presses when both event families arrive. Under pointer lock, plain mouse motion
(`button` -1) is not read for button state: a held fire or aim ends only on an
up event, focus loss or unlock. If mouse capture is rejected after
joining or resuming, a notice asks the player to click the game and retry.

The FPS game owns its crosshair initialization and per-frame drawing, including
the empty-ammo red X. Camera controllers must not redraw it independently:
a later draw without ammo state can erase the warning in the same frame.

## Initialize

```ts
const cameras = CameraSystem.getInstance();
cameras.init(scene, canvas, {
  defaultMode: 'perspective',
});
cameras.setCamera(camera);
```

`init` requires both the scene and canvas in browser code. Headless code passes its own controlled substitute. Select a controller explicitly with `setController` after registration; the `defaultController` config field is not read.

## Controllers

Controller type names in Washoi:

- `fps`;
- `freefly`;
- `isometric`;
- `sidescroll`;
- `follow`;
- `spectator`, used for watched-player views in live chase spectating and demo playback.

Washoi owns `camera/FPSController.ts` and its `camera/components/PlayerVisuals.ts`
helper inside the FPS game checkout. The application registers that controller
under the `fps` ID. Engine camera barrels export the generic controllers and
interfaces; game code imports its concrete FPS controller from the game.
The `spectator` and `giveweapon` commands are discovered by the game's console
loader. The headless game CLI also registers those commands in its FPS composition.

The `spectator` console command selects the local `fps` or `freefly` camera. It
does not select the watched-player `spectator` controller or change server match
membership. With no argument it toggles; `spectator 0` selects FPS and
`spectator 1` selects freefly.

`debug player` stays in the engine and queries the active FPS controller's
optional `getPlayerPosition()` capability through `ICameraController`.

```ts
const changed = cameras.setController('freefly');
const active = cameras.getActiveController();
const registered = cameras.getController('isometric');
```

`setController` detaches the previous controller. For isometric, sidescroll, and follow, it creates or restores an `ArcRotateCamera` when necessary.

Console selection uses:

```text
developer 1
camera mode freefly
camera mode isometric
camera fov 100
camera info
```

`camera mode` selects a controller. `iso` is accepted as a short form of `isometric`. With no argument it reports the active controller by its own type name and lists the names it takes.
This subcommand requires `developer 1`, including its query. `camera fov`,
`camera pos`, `camera info` and the FPS `spectator` toggle remain available
without developer mode.

Unknown controller names, a missing active camera and failed selections return
failures through checked command execution.

`camera fov` does not write the camera: viewport effects rewrite that every frame from `cl_fov`, so the subcommand sets `cl_fov` instead, and reports the range rather than silently clamping a value outside it.
With no value it reports the current setting. A supplied value must be a finite
number from 80 to 110 degrees; malformed values, excess arguments and failed
updates return checked failures.

## Projection modes

`CameraSystem` separately supports:

- `perspective`;
- `orthographic`;
- `fake_ortho`.

Use `createCamera(mode)` or `applyCameraMode(mode)` in code; the console has no projection command.

## Freefly

```text
freefly_speed 300
freefly_collision
freefly_collision 0
freefly_collision mode bsp
```

Entering FPS spectator freefly disables collision and reenables the selected
controller, including one reused after an automated camera session.

Freefly uses the player's own FPS action bindings rather than fixed keys: move is WASD, rise is Jump (Space), sink is Crouch (C, Ctrl or middle mouse), and the speed multiplier is Sprint (Shift). Mouse look needs pointer lock. Rebinding those actions rebinds freefly with them.

The engine's `FreeflyInput` registry supplies the seven movement action IDs and
an idempotent `prepare()` callback, called when the controller attaches. Washoi
registers its mapping at application boot and when its FPS actions are registered.
The controller reads the mapped actions through `InputSystem` each frame, so
binding changes take effect without recreating the camera. The game keeps
ownership of its input contexts.

Without a game adapter, attaching freefly lazily registers engine-local
`freefly_*` actions and activates the `freefly` context if it is not already on
the context stack. These use WASD, Space to rise, C/Ctrl/middle mouse to sink,
and Shift for triple speed. No FPS actions are registered by that fallback.
Register a game's adapter before attaching its cameras; a different mapping
is selected on the next attach.

Held controls reset when the page loses focus, the tab becomes hidden or play
ends. Returning to play requires fresh presses; saved bindings are preserved.
Mouse releases outside the canvas and cancelled touches are handled too.

### Play on a touch screen

Mobile browsers have no pointer lock, so "in play" is its own state
(`src/engine/input/PlayCapture.ts`): `inPlay()` is true while the pointer is
locked or while touch play is held. Gameplay code reads `inPlay()` and listens
for `PLAY_CHANGE` on the document instead of reading pointer lock; the
crosshair, the match menu, chat and pickup prompts follow it. `enterPlay(canvas)`
starts touch play when `InputDevice` reports touch and locks the pointer
otherwise, and `leavePlay()` ends either. A touch on the game canvas starts
touch play, and switching to keyboard and mouse ends it, since the mouse plays
through pointer lock.

`CameraInputHandler.applyLookDelta(dx, dy, sensitivity)` turns the view through
the controller's look modifier (ADS), invert and the pitch clamp. Mouse look
calls it with `m_sensitivity`; touch look calls it with its own. `m_invert 1`
inverts its vertical look (moving the mouse forward, or dragging up, looks
down); the default 0 leaves look as it was. Controller look does not pass
through it: a game inverts the stick with its own setting (Washoi:
`in_pad_invert`).

If the browser denies mouse capture, a dismissible notice explains how to retry.
Fullscreen failures also show feedback, through Settings or Alt+Enter; the
Settings toggle continues to reflect the actual fullscreen state.

Fullscreen gameplay requests browser Keyboard Lock for movement keys when the
game canvas also owns pointer lock. The keys come from the active context's
actions marked `lockInFullscreen`, including binding overrides. FPS marks its
four horizontal movement actions, protecting combinations such as Ctrl+W while
retaining their movement input. Escape is never requested.

Keyboard capture releases on pointer unlock, fullscreen exit, menus without
movement actions, text-field focus, window blur, hidden tabs and input-system
disposal. Supported browsers require a secure context and may ask permission.
Use Alt+Enter or the game's Fullscreen setting; browser F11 fullscreen alone
does not enable this protection. Unsupported browsers retain normal input.
A denied request shows a dismissible notice and is not retried every frame.

## Custom controller

```ts
const controller: ICameraController = new MyController();
cameras.registerController(controller.type, controller);
cameras.setController(controller.type);
```

`ICameraController` requires `attach(camera, scene, canvas)`, `detach`, `update`, configuration accessors, enable state, and `dispose`. `setTarget`, `getTarget` and `setFollowTarget` are optional.

Always remove observers, input contexts, and DOM listeners in `detach`. Do not dispose the shared camera there.

## Position

```text
pos
pos copy
teleport 0 128 0
```

## First-person views

The local FPS camera and every view behind another player's eyes (live
spectating and demo playback) are built the same way, so a watched screen moves
the way the player's own did:

- `createFirstPersonEffects()` in `src/engine/viewport/FirstPersonEffects.ts`
  lists the movement effects a first-person view runs: walk bob, landing
  impact, strafe lean, speed FOV and idle breathing. The FPS controller
  registers these; a watched view runs its own `FirstPersonEffectStack`, so it
  never disturbs the local camera's state. A demo steps its stack on the demo
  clock, and a step of zero (a paused demo) holds the last frame.
- `src/engine/camera/FirstPersonMotion.ts` holds the eye's own motion: the dip
  into a slide (`slidePitch`), the lift through a ledge grab (`easeLedgePitch`)
  and the ease up a step (`smoothStepUp`).
- `applyFirstPersonPose()` in `src/engine/camera/FirstPersonPose.ts` writes an
  eye position, view angles and the effects into a camera through the same
  applicator the local camera uses.

A watched view needs the player's keys, slide and ledge-grab phases and crouch
eye height; snapshots carry them for each player (see
[Networking](./networking.md#snapshot-format)).

## FPS integration

The FPS controller participates in prediction, reconciliation, viewport effects, and weapon view presentation. Keep those game-specific dependencies in the FPS composition and shared hooks rather than adding direct game imports to generic camera code.

See [Camera navigation](../tutorials/beginner/camera-navigation.md) and [Custom camera](../tutorials/advanced/custom-camera.md).
