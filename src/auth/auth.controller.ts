import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';
import { AuthService } from './auth.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { CurrentUserResponseDto } from './dto/current-user-response.dto';
import { LimitAttempts } from './attempts/limit-attempts.decorator';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  @ApiCreatedResponse({ description: 'User registered successfully' })
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public()
  @Post('login')
  @LimitAttempts({
    scope: 'login',
    limit: 10,
    failuresOnly: true,
    identity: 'email',
  })
  @ApiOkResponse({ description: 'User authenticated successfully' })
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto.email, dto.password);
  }

  @Public()
  @Post('refresh')
  @ApiOkResponse({ description: 'Access token refreshed successfully' })
  refresh(@Body() dto: RefreshTokenDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @Public()
  @Post('logout')
  @ApiOkResponse({ description: 'Refresh token invalidated successfully' })
  logout(@Body() dto: RefreshTokenDto) {
    return this.auth.logout(dto.refreshToken);
  }

  @Post('change-password')
  @LimitAttempts({
    scope: 'change-password',
    limit: 5,
    failuresOnly: true,
    identity: 'user',
  })
  @ApiOkResponse({ description: 'Password changed successfully' })
  changePassword(
    @CurrentUser() currentUser: { id: string },
    @Body() dto: ChangePasswordDto,
  ) {
    return this.auth.changePassword(currentUser.id, dto);
  }

  @Public()
  @Post('forgot-password')
  @LimitAttempts({
    scope: 'forgot-password',
    limit: 3,
    failuresOnly: false,
    identity: 'email',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    description:
      'Emails a reset link if the account exists. The response is identical either way.',
  })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Public()
  @Post('reset-password')
  @ApiOkResponse({ description: 'Password reset successfully' })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto);
  }

  @Public()
  @Post('verify-email')
  @ApiOkResponse({ description: 'Email verified successfully' })
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.auth.verifyEmail(dto);
  }

  @Post('resend-verification')
  @LimitAttempts({
    scope: 'resend-verification',
    limit: 3,
    failuresOnly: false,
    identity: 'user',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ description: 'Sends a new email verification link' })
  resendVerification(@CurrentUser() currentUser: { id: string }) {
    return this.auth.resendVerification(currentUser.id);
  }

  @Get('me')
  @ApiOkResponse({ type: CurrentUserResponseDto })
  me(@CurrentUser() currentUser: { id: string }) {
    return this.auth.getCurrentUser(currentUser.id);
  }
}
