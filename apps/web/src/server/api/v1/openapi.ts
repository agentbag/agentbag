import { ApiError, CLI_NAME, PRODUCT_NAME } from "@agentbag/contract"
import type { OpenAPIHono } from "@hono/zod-openapi"
import { z } from "zod"
import { settings } from "../../settings"

export const API_PATH = "/api/v1"

type Registry = OpenAPIHono["openAPIRegistry"]
type Route = Extract<Registry["definitions"][number], { type: "route" }>
type Json = Record<string, unknown>

/** The one way in, as `routes/device.ts` and `bearer` have it. */
const TOKEN = [
  "The token of one machine, sent as `Authorization: Bearer <token>`.",
  `A person approves it: POST ${API_PATH}/device/code answers with a code and an address,`,
  "the person opens that address, signs in and confirms the code,",
  `and POST ${API_PATH}/device/token then hands out the token once.`,
].join(" ")

const ABOUT = [
  `The API that the ${CLI_NAME} command line tool uses to keep the setup of coding agents the same on every machine.`,
  "A bag holds files by path. Their contents are uploaded and fetched by SHA-256, and every change of a bag is a version that can be restored.",
  "A request over a limit gets 429 with the seconds to wait in Retry-After.",
].join(" ")

/**
 * What the routes and the schemas of the contract say, as OpenAPI 3.1. Zod
 * writes the schemas itself, because the generator of `@hono/zod-openapi` puts
 * the flags of a regular expression into its pattern, which then fits nothing.
 */
export function describeApi({ definitions }: Registry) {
  const paths: Record<string, Json> = {}
  for (const definition of definitions) {
    if (definition.type !== "route") continue
    const { route } = definition
    const path = `${API_PATH}${route.path}`
    paths[path] = { ...paths[path], [route.method]: operationOf(route) }
  }
  return {
    openapi: "3.1.0",
    info: { title: `${PRODUCT_NAME} API`, version: "1", description: ABOUT },
    servers: [{ url: settings.origin }],
    security: [{ machine: [] }],
    components: {
      securitySchemes: {
        machine: { type: "http", scheme: "bearer", description: TOKEN },
      },
      schemas: { ApiError: schemaOf(ApiError) },
    },
    paths,
  }
}

function operationOf({ request, responses, ...route }: Route["route"]) {
  const { operationId, summary, description, security } = route
  const parameters = [
    ...parametersOf("path", request?.params),
    ...parametersOf("query", request?.query),
  ]
  const { body } = request ?? {}
  return {
    operationId,
    summary,
    ...(description && { description }),
    ...(security && { security }),
    ...(parameters.length > 0 && { parameters }),
    ...(body && {
      requestBody: {
        required: body.required ?? false,
        content: contentOf(body.content),
      },
    }),
    responses: {
      ...Object.fromEntries(
        Object.entries(responses).map(([status, answer]) => [
          status,
          {
            description: "description" in answer ? answer.description : "",
            ...("content" in answer &&
              answer.content && { content: contentOf(answer.content) }),
          },
        ])
      ),
      default: {
        description: "Refused, or failed. The code in the body says why.",
        content: contentOf({ "application/json": { schema: ApiError } }),
      },
    },
  }
}

const contentOf = (content: object) =>
  Object.fromEntries(
    Object.entries(content).map(([type, { schema }]) => [
      type,
      { schema: schema instanceof z.ZodType ? bodySchemaOf(schema) : schema },
    ])
  )

const bodySchemaOf = (schema: z.ZodType) =>
  schema === ApiError
    ? { $ref: "#/components/schemas/ApiError" }
    : schemaOf(schema)

/** `input`: what is sent, before the tool or the server reads it. */
function schemaOf(schema: z.ZodType, io: "input" | "output" = "input") {
  const { $schema, ...json } = z.toJSONSchema(schema, { io })
  return json
}

function parametersOf(place: "path" | "query", schema: unknown) {
  if (!(schema instanceof z.ZodObject)) return []
  return Object.entries(schema.shape as Record<string, z.ZodType>).map(
    ([name, field]) => ({
      name,
      in: place,
      required: !field.safeParse(undefined).success,
      // Numbers arrive as text: only the result of reading them has their form.
      schema: schemaOf(field, "output"),
    })
  )
}
