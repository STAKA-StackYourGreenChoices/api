import { Body, Controller, Delete, Get, Header } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AccountDataService } from './account-data.service';
import { AccountDeletionService } from './account-deletion.service';
import { DeleteAccountDto } from './delete-account.dto';
import { LimitAttempts } from '../auth/attempts/limit-attempts.decorator';
import { ApiBadRequestResponse, ApiConflictResponse } from '@nestjs/swagger';

@Controller('me')
@ApiTags('me')
@ApiBearerAuth()
@ApiUnauthorizedResponse()
export class AccountDataController {
  constructor(
    private readonly data: AccountDataService,
    private readonly deletion: AccountDeletionService,
  ) {}
  @Delete()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({
    description:
      'Account anonymized, sessions and shares revoked; receipt cleanup scheduled',
    schema: {
      type: 'object',
      properties: { success: { type: 'boolean', example: true } },
      required: ['success'],
    },
  })
  @ApiBadRequestResponse({
    description: 'Provide exactly one confirmation method',
  })
  @ApiConflictResponse({ description: 'Phone changed concurrently; retry' })
  @LimitAttempts({
    scope: 'delete-account',
    identity: 'user',
    limit: 5,
    failuresOnly: true,
  })
  delete(@CurrentUser() user: { id: string }, @Body() dto: DeleteAccountDto) {
    return this.deletion.delete(user.id, dto);
  }
  @Get('export')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Disposition', 'attachment; filename="staka-data.json"')
  @ApiOkResponse({
    description:
      'Private JSON export of profile, cards, claims, shares, orders and OTP metadata. Excludes credentials, code hashes and receipt files/locations.',
    schema: {
      type: 'object',
      required: [
        'schemaVersion',
        'exportedAt',
        'profile',
        'cards',
        'claims',
        'shares',
        'orders',
        'otpChallenges',
        'brandMemberships',
        'brandInvites',
        'brandContacts',
        'claimDisputes',
        'auditLogs',
        'events',
        'notifications',
        'devices',
        'notificationSettings',
        'points',
        'pointsBalance',
      ],
      properties: {
        schemaVersion: { type: 'integer', example: 1 },
        exportedAt: { type: 'string', format: 'date-time' },
        profile: { type: 'object' },
        cards: { type: 'array', items: { type: 'object' } },
        claims: { type: 'array', items: { type: 'object' } },
        shares: { type: 'array', items: { type: 'object' } },
        orders: { type: 'array', items: { type: 'object' } },
        otpChallenges: { type: 'array', items: { type: 'object' } },
        brandMemberships: { type: 'array', items: { type: 'object' } },
        brandInvites: { type: 'array', items: { type: 'object' } },
        brandContacts: { type: 'array', items: { type: 'object' } },
        claimDisputes: { type: 'array', items: { type: 'object' } },
        auditLogs: { type: 'array', items: { type: 'object' } },
        events: { type: 'array', items: { type: 'object' } },
        notifications: { type: 'array', items: { type: 'object' } },
        devices: { type: 'array', items: { type: 'object' } },
        notificationSettings: { type: 'object' },
        points: { type: 'array', items: { type: 'object' } },
        pointsBalance: { type: 'integer' },
      },
    },
  })
  export(@CurrentUser() user: { id: string }) {
    return this.data.export(user.id);
  }
}
