import { defineHandler } from "nitro"
import { openEvents } from "./events"

export default defineHandler((event) => openEvents(event.req))
