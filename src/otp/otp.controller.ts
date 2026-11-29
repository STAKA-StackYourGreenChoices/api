import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiOkResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { clientIp } from '../common/client-ip';
import {
  OtpChallengeDto,
  OtpResultDto,
  RequestOtpDto,
  VerifyOtpDto,
} from './otp.dto';
import { OtpService } from './otp.service';

@Public()
@ApiTags('auth')
@Controller('auth/otp')
@ApiTooManyRequestsResponse({
  description: 'OTP limit reached; Retry-After gives seconds remaining',
})
export class OtpController {
  constructor(private readonly otp: OtpService) {}
  @Post('request')
  @HttpCode(200)
  @ApiOkResponse({ type: OtpChallengeDto })
  request(@Body() dto: RequestOtpDto, @Req() req: Request) {
    return this.otp.request(dto.phone, clientIp(req));
  }
  @Post('verify')
  @HttpCode(200)
  @ApiOkResponse({ type: OtpResultDto })
  @ApiUnauthorizedResponse({
    description: 'Invalid, expired, or consumed code',
  })
  verify(@Body() dto: VerifyOtpDto) {
    return this.otp.verifySignIn(dto);
  }
}
