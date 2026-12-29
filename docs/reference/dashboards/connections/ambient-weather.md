---
title: "Ambient Weather"
description: "Readings an Ambient Weather station pushes to your Tilez Hub (its Customized upload), in metric and US units. Only on a Tilez Hub."
sidebar:
  order: 2
---

<!-- Generated from the schemas by apps/app/src/reference/reference_pages.ts: do not edit by hand. -->

Readings an Ambient Weather station pushes to your Tilez Hub (its Customized upload), in metric and US units. Only on a Tilez Hub.

Only on a Tilez Hub: a connection of it is added on the hub's admin page, under Data logging, not in a dashboard. The device pushes its readings to the hub, at `/push/<the name in its address>/<its secret>`, from the home network; each number it sends is logged. A dashboard reads them with the [Tilez Hub history](tilez-hub.md) connection.

## Settings (`config`)

| Field | Type | Default | What |
|---|---|---|---|
| `path` | name | **required** | **Name**. Part of the address the device sends to. Letters, digits, - and _ only. |
| `secret` | text |  | **Secret**. Keeps others from sending here. Leave it empty and the hub makes one. *A credential.* |

## What a data source reads (`params`)

| Field | Type | Default | What |
|---|---|---|---|
| `attribute` | text | **required** | **Value**. One of the station’s readings, in metric or US units. |
