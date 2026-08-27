import { Controller, Get, Head, Param, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { LocalStorageService } from './local-storage.service.js';

@Controller('storage/local')
export class LocalStorageController {
  constructor(private readonly storage: LocalStorageService) {}

  @Put(':token')
  async upload(@Param('token') token: string, @Req() request: Request, @Res() response: Response) {
    const etag = await this.storage.acceptUpload(token, request);
    response.setHeader('ETag', `"${etag}"`);
    response.status(200).end();
  }

  @Get(':token')
  read(@Param('token') token: string, @Req() request: Request, @Res() response: Response) {
    return this.storage.serve(token, request, response);
  }

  @Head(':token')
  head(@Param('token') token: string, @Req() request: Request, @Res() response: Response) {
    return this.storage.serve(token, request, response, true);
  }
}
