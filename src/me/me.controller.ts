import { Body, Controller, Delete, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { LimitAttempts } from '../auth/attempts/limit-attempts.decorator';
import { clientIp } from '../common/client-ip';
import { OtpChallengeDto, RequestOtpDto, VerifyCodeDto } from '../otp/otp.dto';
import { UserResponseDto } from '../users/dto/user-response.dto';
import { AddEmailDto, SetPasswordDto } from './me.dto';
import { MeService } from './me.service';

@ApiTags('me')
@ApiBearerAuth()
@ApiUnauthorizedResponse()
@ApiBadRequestResponse()
@ApiConflictResponse()
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}
  @Post('phone')
  @HttpCode(200)
  @ApiOkResponse({ type: OtpChallengeDto })
  @LimitAttempts({
    scope: 'link-phone',
    identity: 'user',
    limit: 5,
    failuresOnly: false,
  })
  requestPhone(
    @CurrentUser() user: { id: string },
    @Body() dto: RequestOtpDto,
    @Req() req: Request,
  ) {
    return this.me.requestPhone(user.id, dto.phone, clientIp(req));
  }

  @Post('phone/verify')
  @ApiTooManyRequestsResponse({
    description:
      'Five wrong codes exhaust the challenge; Retry-After gives seconds remaining',
  })
  @HttpCode(200)
  @ApiOkResponse({ type: UserResponseDto })
  verifyPhone(@CurrentUser() user: { id: string }, @Body() dto: VerifyCodeDto) {
    return this.me.verifyPhone(user.id, dto);
  }

  @Delete('phone')
  @ApiOkResponse({
    description: 'Phone removed; email/password sign-in remains',
  })
  removePhone(@CurrentUser() user: { id: string }) {
    return this.me.removePhone(user.id);
  }

  @Post('email')
  @HttpCode(200)
  @ApiOkResponse({ description: 'Email added; verification email sent' })
  @LimitAttempts({
    scope: 'add-email',
    identity: 'user',
    limit: 3,
    failuresOnly: false,
  })
  addEmail(@CurrentUser() user: { id: string }, @Body() dto: AddEmailDto) {
    return this.me.addEmail(user.id, dto.email);
  }

  @Post('password')
  @HttpCode(200)
  @ApiOkResponse({ description: 'First password set; refresh tokens revoked' })
  @LimitAttempts({
    scope: 'set-password',
    identity: 'user',
    limit: 5,
    failuresOnly: false,
  })
  setPassword(
    @CurrentUser() user: { id: string },
    @Body() dto: SetPasswordDto,
  ) {
    return this.me.setPassword(user.id, dto.newPassword);
  }
}
