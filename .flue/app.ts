import { setProvider } from '@flue/runtime'
import { cloudflareBindingProvider } from '@flue/runtime/cloudflare/workers-ai'
import { createAgentRouter } from '@flue/runtime/routing'
import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import { requireSession, type AppEnv } from '../worker/auth'
import { COACH_MOUNT } from '../src/features/coach/protocol'
import { requireOwnConversation } from '../worker/coach-access'
import { nativeAppCors } from '../worker/cors'
import worker from '../worker/index'
import { Coach } from './agents/coach'

setProvider(
	cloudflareBindingProvider({
		binding: env.AI,
		gateway: { id: env.AI_GATEWAY_ID },
	})
)
// Imported only in mock mode, so the scripted model stays out of the code
// a production Worker loads.
if (env.COACH_MODEL.startsWith('mock/'))
	setProvider((await import('./coach/mock')).mockCoachProvider())

const app = new Hono<AppEnv>()

// Ahead of every /api route, so a preflight is answered before requireSession
// rejects it for having no token.
app.use('/api/*', nativeAppCors)
app.use(`${COACH_MOUNT}/*`, requireSession, requireOwnConversation)
app.route(COACH_MOUNT, createAgentRouter(Coach))

app.route('/', worker)

export default app
