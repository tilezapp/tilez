---
title: "Clock tile"
description: "The time and the date, here or in another time zone, in figures or on a dial."
sidebar:
  order: 6
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

The time and the date, here or in another time zone, in figures or on a dial.

In a dashboard file: `"type": "clock"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "clock",
    "label": "New York",
    "layout": { "x": 1, "y": 1, "width": 2, "height": 1 },
    "options": {
        "showDate": true,
        "dateFormat": "EEE d MMM",
        "timeFormat": "h:mm a",
        "timeZone": "America/New_York"
    }
}
```

It has no data source.

A [style](../style-files.md#tile-style-files) can set any of its options. Picking a style sets the options it gives, and leaves the tile's others as they are.

## Options

| Field | Type | Default | What |
|---|---|---|---|
| `face` | one of `digital`, `analog` | `digital` | **Clock**. The time in figures, or on a dial with hands. |
| `showTime` | `true` or `false` | `true` | **Show the time**. |
| `timeFormat` | text |  | **Time format**. Digital clock only. Pick a format, or type your own under Other…. |
| `secondsHand` | `true` or `false` | `false` | **Seconds hand**. Analog only. |
| `showDate` | `true` or `false` | `false` | **Show the date**. |
| `dateFormat` | text |  | **Date format**. Pick a format, or type your own under Other…. |
| `timeZone` | text |  | **Time zone**. Empty: this device's time zone. |
