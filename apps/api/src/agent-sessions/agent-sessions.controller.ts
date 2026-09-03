import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import {
  activeAgentSessionStatuses,
  agentSessionAnswerInputSchema,
  agentSessionMessageInputSchema,
  createAgentSessionInputSchema,
  type AgentEventDto,
  type AgentSessionAnswerInput,
  type AgentSessionMessageInput,
  type CreateAgentSessionInput,
} from '@uvb/contracts';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AgentSessionsService } from './agent-sessions.service.js';

export function formatAgentSseEvent(event: AgentEventDto): string {
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

@Controller()
@UseGuards(JwtAuthGuard)
export class AgentSessionsController {
  constructor(private readonly sessions: AgentSessionsService) {}

  @Post('projects/:projectId/canvases/:canvasId/agent-sessions')
  startForCanvas(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('canvasId') canvasId: string,
    @Body(new ZodValidationPipe(createAgentSessionInputSchema)) input: CreateAgentSessionInput,
  ) {
    return this.sessions.start(user.id, projectId, canvasId, input);
  }

  @Get('projects/:projectId/canvases/:canvasId/agent-sessions/active')
  activeForCanvas(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Param('canvasId') canvasId: string) {
    return this.sessions.getActive(user.id, projectId, canvasId);
  }

  @Get('projects/:projectId/canvases/:canvasId/agent-sessions')
  listForCanvas(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Param('canvasId') canvasId: string) {
    return this.sessions.list(user.id, projectId, canvasId);
  }

  @Post('projects/:projectId/agent-sessions')
  start(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body(new ZodValidationPipe(createAgentSessionInputSchema)) input: CreateAgentSessionInput,
  ) {
    return this.sessions.start(user.id, projectId, input);
  }

  @Get('projects/:projectId/agent-sessions/active')
  active(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Query('canvasId') canvasId?: string) {
    return this.sessions.getActive(user.id, projectId, canvasId);
  }

  @Get('projects/:projectId/agent-sessions')
  list(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Query('canvasId') canvasId?: string) {
    return this.sessions.list(user.id, projectId, canvasId);
  }

  @Get('agent-sessions/:sessionId')
  get(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.sessions.get(user.id, sessionId);
  }

  @Get('agent-sessions/:sessionId/commit-preview')
  commitPreview(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.sessions.latestProductionPreview(user.id, sessionId);
  }

  @Get('agent-sessions/:sessionId/events')
  async events(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Query('after') afterValue: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    let cursor = Number.isSafeInteger(Number(afterValue)) && Number(afterValue) >= 0 ? Number(afterValue) : 0;
    await this.sessions.get(user.id, sessionId);
    response.status(HttpStatus.OK);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();
    let polls = 0;
    while (!response.destroyed && !response.writableEnded) {
      const events = await this.sessions.events(user.id, sessionId, cursor);
      for (const event of events) {
        if (event.seq !== cursor + 1) {
          response.write(`event: gap\ndata: ${JSON.stringify({ expected: cursor + 1, actual: event.seq })}\n\n`);
        }
        response.write(formatAgentSseEvent(event));
        cursor = event.seq;
      }
      if (events.length === 500) continue;
      const session = await this.sessions.get(user.id, sessionId);
      if (!activeAgentSessionStatuses.includes(session.status as (typeof activeAgentSessionStatuses)[number])) break;
      polls += 1;
      if (polls % 15 === 0) response.write(': heartbeat\n\n');
      await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
    }
    if (!response.destroyed && !response.writableEnded) response.end();
  }

  @Post('agent-sessions/:sessionId/messages')
  message(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Body(new ZodValidationPipe(agentSessionMessageInputSchema)) input: AgentSessionMessageInput,
  ) {
    return this.sessions.message(user.id, sessionId, input);
  }

  @Post('agent-sessions/:sessionId/answers')
  @HttpCode(HttpStatus.NO_CONTENT)
  async answer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Body(new ZodValidationPipe(agentSessionAnswerInputSchema)) input: AgentSessionAnswerInput,
  ): Promise<void> {
    await this.sessions.answer(user.id, sessionId, input);
  }

  @Post('agent-sessions/:sessionId/stop')
  stop(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.sessions.stop(user.id, sessionId);
  }

  @Post('agent-sessions/:sessionId/undo')
  undo(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.sessions.undo(user.id, sessionId);
  }
}
