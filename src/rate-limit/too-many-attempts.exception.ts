import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import { Response } from 'express';

export class TooManyAttemptsException extends HttpException {
  constructor(readonly retryAfter: number) {
    super(
      {
        statusCode: 429,
        message: `Too many attempts. Please wait ${Math.ceil(retryAfter / 60)} minutes and try again.`,
        error: 'Too Many Requests',
      },
      429,
    );
  }
}

@Catch(TooManyAttemptsException)
export class TooManyAttemptsFilter implements ExceptionFilter {
  catch(error: TooManyAttemptsException, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse<Response>()
      .setHeader('Retry-After', String(error.retryAfter))
      .status(429)
      .json(error.getResponse());
  }
}
