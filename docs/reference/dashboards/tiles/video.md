---
title: "Camera tile"
description: "Live video from a camera."
sidebar:
  order: 14
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Live video from a camera.

In a dashboard file: `"type": "video"`, with the `options` below. Every tile also has the fields under [Every tile](../dashboard-file.md#every-tile).

## Example

A tile, as it goes in a screen's `tiles`:

```json
{
    "type": "video",
    "label": "Driveway",
    "layout": { "x": 1, "y": 1, "width": 2, "height": 2 },
    "options": { "url": "rtsp://192.168.1.5:554/stream1" }
}
```

It has no data source.

A [style](../style-files.md#tile-style-files) can set any of its options, except those marked *A style can't set it*: the tile's data sources, the commands it sends and what they send, and credentials. Picking a style sets the options it gives, and leaves the tile's others as they are.

It is set up one of two ways, each with its own options.

## An address

The camera's RTSP address, typed in.

| Field | Type | Default | What |
|---|---|---|---|
| `url` | text | **required** | **Address**. The camera's video address, such as rtsp://192.168.1.20/stream. *A style can't set it.* |

## From a connection

Live video from a connection, such as Home Assistant.

| Field | Type | Default | What |
|---|---|---|---|
| `source` | data source name | `primary` | **Camera**. One of the tile's data sources, by name, that gives a video. *A style can't set it.* |
