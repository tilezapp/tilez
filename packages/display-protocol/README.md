# The display protocol

How a **display**, a touchscreen without a browser such as a Waveshare ESP32-P4 board with Tilez Display, and a **Tilez Hub** talk. The hub runs a page for each display, and sends the display what changes on it as pictures; the display sends its touches back (docs/specs/displays.md §5 and §6, DY-30 and DY-31). This is **version 1**.

This package holds the protocol's description (this file), its TypeScript side (the messages, the picture frames, QOI), and its **test cases** (`cases/`), which the hub's tests and the firmware's tests both run.

## The connection

- The display opens a **WebSocket to the hub**: `ws://<hub>/display` on the home network, `wss://<hub>/display` through the hub's reverse proxy (DY-11).
- **Text frames** carry messages: JSON, one per frame, each with its `type`, either way.
- **Binary frames** carry pictures, from the hub to the display.
- A receiver **drops** a message it cannot read and one of a type it does not know, and leaves out fields it does not know. A newer side can so add messages and fields without breaking an older one.

## Joining, and coming back

1. The display says **`hello`**: what it is, and its `token` if it has one.
2. **With a token the hub knows:** the hub says **`welcome`**, and sends the whole screen.
3. **Without a token,** the hub's pairing mode decides:
   - **open:** **`joined`**, with the token the display keeps, then `welcome`;
   - **PIN:** **`joining`** (`mode` `pin`). The display asks for the PIN and says **`join`** with it. Right: `joined` and `welcome`. Wrong: **`refused`** (`pin`), and the display may try again;
   - **codes:** `joining` (`mode` `code`, with the `code`). The display shows the code until the hub's admin page allows it: `joined` and `welcome`. After ten minutes: `refused` (`lapsed`), and the display asks again with `join`.
4. **A token the hub does not know,** as after the display was removed on the admin page: `refused` (`removed`). The display forgets its token, and joins again.

## The display's messages

| `type` | Fields | When |
|---|---|---|
| `hello` | `protocol` (1); `display`: `id` (the board's own, the same after a restart), `board` (`4b`), `firmware` (its version), `width` and `height` (pixels), `formats` (`qoi`, `jpeg`); `token`, where it has one | first, on every connection |
| `join` | `pin`, where the hub asks for one | to join by PIN, or to ask again for a code |
| `touch` | `phase` (`down`, `move`, `up`), `x` and `y` (the display's pixels) | a finger down, moving by 2 pixels or more, up |
| `drawn` | `picture`: the picture's id | a picture is on the screen, or could not be drawn: the hub then sends the next of its region |

## The hub's messages

| `type` | Fields | When |
|---|---|---|
| `welcome` | `protocol` (1); `name`: the display's name on the hub | the display is in |
| `joining` | `mode` (`pin`, `code`); `code`, to show, with `code` | a display without a token, by the pairing mode |
| `joined` | `token`: kept by the display, sent in each `hello` | the display joined |
| `refused` | `reason`: `pin` (wrong), `lapsed` (not allowed within ten minutes), `removed` (a token the hub does not know), `protocol` (a version the hub does not speak), `full` (too many displays) | the display is turned away |
| `tiles` | `tiles`: each `x`, `y`, `width`, `height` (the display's pixels) and `tappable` | the tiles' places changed: the display dims a tappable tile at a touch, at once (DY-4) |
| `backlight` | `level`: 0 (off) to 100 | brightness and sleep (DY-7) |
| `update` | `version`, `url` | new firmware is there (DY-8) |

## Pictures

A picture is one binary frame: a header of 16 bytes, little-endian, then the picture's bytes.

| Byte | Size | What |
|---|---|---|
| 0 | u8 | kind: 1, a picture |
| 1 | u8 | format: 3 QOI, 4 JPEG |
| 2 | u16 | x: where its top left goes, in the display's pixels |
| 4 | u16 | y |
| 6 | u16 | width |
| 8 | u16 | height |
| 10 | u16 | 0, kept for later |
| 12 | u32 | id, which `drawn` names |
| 16 | | the picture's bytes |

- **QOI** ([qoiformat.org](https://qoiformat.org), specification 1.0), with 3 channels, sRGB: for the interface, lossless.
- **JPEG:** baseline JFIF, with JFIF's **full range** of colors, its width a multiple of 8. For photos: picture and camera tiles. The hub widens a region to such a width; the extra pixels are what the screen shows around it. *A display whose decoder reads colors in the video range (16 to 235), as the 4B's does, converts them itself, with the full range (the owner, 2026-12-19).*
- The display draws a picture at its place, cut at the screen's edges, and says `drawn`.
- **The newest wins:** the hub sends a region's next picture once the display has drawn the one before. Newer changes of it meanwhile replace each other.

## Test cases

In `cases/`, as JSON, for both sides:

- `display-messages.json` and `hub-messages.json`: a message's text, whether it is read (`ok`), and what is read from it;
- `pictures.json`: a frame's bytes in hex, whether it is read, and the picture read from it;
- `qoi.json`: small pictures (their RGB bytes in hex) and their QOI bytes, one for each of QOI's operations.

This package's tests run them (`test/cases.test.ts`), and so do the firmware's. A change to the protocol changes the cases, so that each side's tests fail until it follows.
