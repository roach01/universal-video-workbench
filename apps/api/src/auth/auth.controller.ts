import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { loginInputSchema, registerInputSchema, type LoginInput, type RegisterInput } from '@uvb/contracts';
import type { CookieOptions, Request, Response } from 'express';
import ms from 'ms';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { Environment } from '../config/environment.js';
import { AuthService, type AuthTokens } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

const refreshCookie = 'uvb_refresh';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly config: ConfigService<Environment, true>) {}

  @Post('register')
  async register(@Body(new ZodValidationPipe(registerInputSchema)) input: RegisterInput, @Res({ passthrough: true }) response: Response) {
    return this.respond(await this.auth.register(input), response);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body(new ZodValidationPipe(loginInputSchema)) input: LoginInput, @Res({ passthrough: true }) response: Response) {
    return this.respond(await this.auth.login(input), response);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.respond(await this.auth.refresh(request.cookies?.[refreshCookie] as string | undefined), response);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    await this.auth.logout(request.cookies?.[refreshCookie] as string | undefined);
    response.clearCookie(refreshCookie, this.refreshCookieSecurity());
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.currentUser(user.id);
  }

  private respond(tokens: AuthTokens, response: Response) {
    const maxAge = ms(this.config.getOrThrow('JWT_REFRESH_TTL') as ms.StringValue);
    if (typeof maxAge !== 'number') throw new Error('JWT_REFRESH_TTL is invalid');
    response.cookie(refreshCookie, tokens.refreshToken, {
      ...this.refreshCookieSecurity(),
      maxAge,
    });
    return { accessToken: tokens.accessToken, user: tokens.user };
  }

  private refreshCookieSecurity(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.getOrThrow('COOKIE_SECURE'),
      path: '/api/v1/auth',
    };
  }
}
