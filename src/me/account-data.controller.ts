import { Controller, Get, Header } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AccountDataService } from './account-data.service';

@Controller('me')
@ApiTags('me')
@ApiBearerAuth()
@ApiUnauthorizedResponse()
export class AccountDataController {
  constructor(private readonly data: AccountDataService) {}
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
      },
    },
  })
  export(@CurrentUser() user: { id: string }) {
    return this.data.export(user.id);
  }
}
