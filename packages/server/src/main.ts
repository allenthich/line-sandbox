import { NodeRuntime } from "@effect/platform-node";
import { Layer } from "effect";
import { makeServer } from "./app.ts";
import { SandboxSettings } from "./config.ts";

NodeRuntime.runMain(Layer.launch(makeServer().pipe(Layer.provide(SandboxSettings.layer))));
