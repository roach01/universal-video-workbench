import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { AuthenticatedUser } from '../common/current-user.js';
import type { Environment } from '../config/environment.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService<Environment, true>) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow('JWT_ACCESS_SECRET'),
    });
  }

  validate(payload: { sub: string; email: string; role?: 'ADMIN' | 'USER'; type: string }): AuthenticatedUser {
    if (payload.type !== 'access') throw new Error('Invalid token type');
    return { id: payload.sub, email: payload.email, role: payload.role ?? 'USER' };
  }
}
