import { Body, Controller, Get, Param, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
import {
  createCanvasAgentSessionSchema, canvasAgentMessageSchema, canvasAgentAnswerSchema, canvasAgentSettingsSchema,
  type CanvasAgentBrain,
} from '@uvb/contracts';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { ToolRequestUserInputResponse } from '../codex/generated/v2/ToolRequestUserInputResponse.js';
import { CanvasAgentService } from './canvas-agent.service.js';

@Controller('canvas-agent')
@UseGuards(JwtAuthGuard)
export class CanvasAgentController {
  constructor(private readonly agent: CanvasAgentService) {}
  @Get('settings')
  settings(@CurrentUser() user: AuthenticatedUser) { return this.agent.settings(user.id); }
  @Put('settings')
  saveSettings(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(canvasAgentSettingsSchema)) input: { brain: CanvasAgentBrain }) {
    return this.agent.saveSettings(user.id, input.brain);
  }
  @Get('sessions')
  list(@CurrentUser() user: AuthenticatedUser, @Query('projectId') projectId: string, @Query('canvasId') canvasId: string) {
    return this.agent.list(user.id, projectId, canvasId);
  }
  @Post('sessions')
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createCanvasAgentSessionSchema)) input: { projectId: string; canvasId: string; brain: CanvasAgentBrain }) {
    return this.agent.create(user.id, input);
  }
  @Get('sessions/:id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) { return this.agent.get(user.id, id); }
  @Post('sessions/:id/messages')
  message(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body(new ZodValidationPipe(canvasAgentMessageSchema)) input: { text: string; selectedNodeIds: string[] }) {
    return this.agent.message(user.id, id, input);
  }
  @Post('sessions/:id/answers/:questionId')
  answer(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Param('questionId') questionId: string, @Body(new ZodValidationPipe(canvasAgentAnswerSchema)) input: ToolRequestUserInputResponse) {
    return this.agent.answer(user.id, id, questionId, input);
  }
  @Post('sessions/:id/stop')
  stop(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) { return this.agent.stop(user.id, id); }
  @Post('sessions/:id/resume')
  resume(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) { return this.agent.resume(user.id, id); }
  @Get('sessions/:id/events')
  async events(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query('after') after: string | undefined, @Res() response: Response) {
    await this.agent.get(user.id, id);
    response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    response.flushHeaders();
    let closed = false, cursor = Math.max(0, Number.parseInt(after ?? '0', 10) || 0), lastSnapshot = '';
    response.on('close', () => { closed = true; });
    const send = (data: unknown) => { if (!closed) response.write('data: ' + JSON.stringify(data) + '\n\n'); };
    try {
      const deadline = Date.now() + 5 * 60_000;
      while (!closed && Date.now() < deadline) {
        const events = await this.agent.events(user.id, id, cursor);
        for (const event of events) { send({ type: 'event', event }); cursor = event.id; }
        const snapshot = await this.agent.get(user.id, id), serialized = JSON.stringify(snapshot);
        if (serialized !== lastSnapshot) { send({ type: 'snapshot', session: snapshot }); lastSnapshot = serialized; }
        if (events.length === 200) continue;
        response.write(': heartbeat\n\n');
        await new Promise(resolve => setTimeout(resolve, 1_000));
      }
    } catch (error) { send({ type: 'stream.error', message: error instanceof Error ? error.message : '会话连接中断' }); }
    finally { if (!closed) response.end(); }
  }
}
