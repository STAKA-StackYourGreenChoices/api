import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { LimitAttempts } from '../auth/attempts/limit-attempts.decorator';
import { BrandRole } from './brand-role.decorator';
import {
  ApplicationDto,
  AcceptBrandInviteDto,
  BrandProfileDto,
  InviteBrandDto,
  ReviewBrandDto,
} from './onboarding.dto';
import { OnboardingService } from './onboarding.service';

@ApiTags('brand onboarding')
@ApiBearerAuth()
@Controller()
export class OnboardingController {
  constructor(private readonly service: OnboardingService) {}
  @Post('brand-applications')
  @LimitAttempts({
    scope: 'brand-apply',
    identity: 'user',
    limit: 5,
    failuresOnly: false,
  })
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'logo', maxCount: 1 },
        { name: 'document', maxCount: 1 },
      ],
      { limits: { fileSize: 5 * 1024 * 1024, files: 2 } },
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'contactName', 'contactEmail', 'logo', 'document'],
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        contactName: { type: 'string' },
        contactEmail: { type: 'string' },
        contactPhone: { type: 'string' },
        websiteUrl: { type: 'string' },
        logo: { type: 'string', format: 'binary' },
        document: { type: 'string', format: 'binary' },
      },
    },
  })
  apply(
    @CurrentUser() user: { id: string },
    @Body() dto: ApplicationDto,
    @UploadedFiles()
    files: { logo?: Express.Multer.File[]; document?: Express.Multer.File[] },
  ) {
    return this.service.apply(
      user.id,
      dto,
      files?.logo?.[0],
      files?.document?.[0],
    );
  }
  @Get('me/brand-applications') mine(@CurrentUser() user: { id: string }) {
    return this.service.mine(user.id);
  }
  @Patch('brand-applications/:id')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'logo', maxCount: 1 },
        { name: 'document', maxCount: 1 },
      ],
      { limits: { fileSize: 5 * 1024 * 1024, files: 2 } },
    ),
  )
  resubmit(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: BrandProfileDto,
    @UploadedFiles()
    files?: { logo?: Express.Multer.File[]; document?: Express.Multer.File[] },
  ) {
    return this.service.edit(id, user.id, dto, true, files);
  }
  @Get('admin/brand-applications/:id') @Roles('ADMIN') detail(
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.adminDetail(id);
  }
  @Get('admin/brand-applications') @Roles('ADMIN') list() {
    return this.service.adminList();
  }
  @Post('admin/brands/:id/review') @Roles('ADMIN') review(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: ReviewBrandDto,
  ) {
    return this.service.review(id, user.id, dto);
  }
  @Get('admin/brand-applications/:id/document')
  @Roles('ADMIN')
  @Header('Cache-Control', 'no-store')
  document(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.file(id, 'document');
  }
  @Get('admin/brand-applications/:id/logo')
  @Roles('ADMIN')
  @Header('Cache-Control', 'no-store')
  logo(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.file(id, 'logo');
  }
  @Get('brand/:brandId') @BrandRole('MEMBER') profile(
    @Param('brandId', ParseUUIDPipe) id: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.service.profile(id, user.id);
  }
  @Patch('brand/:brandId') @BrandRole('OWNER') edit(
    @Param('brandId', ParseUUIDPipe) id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: BrandProfileDto,
  ) {
    return this.service.edit(id, user.id, dto);
  }
  @Get('brand/:brandId/members') @BrandRole('MEMBER') members(
    @Param('brandId', ParseUUIDPipe) id: string,
  ) {
    return this.service.members(id);
  }
  @Post('brand/:brandId/invites')
  @BrandRole('OWNER')
  @Header('Cache-Control', 'no-store')
  @LimitAttempts({
    scope: 'brand-invite',
    identity: 'user',
    limit: 20,
    failuresOnly: false,
  })
  invite(
    @Param('brandId', ParseUUIDPipe) id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: InviteBrandDto,
  ) {
    return this.service.invite(id, user.id, dto);
  }
  @Post('brand-invites/accept')
  @LimitAttempts({
    scope: 'brand-accept',
    identity: 'user',
    limit: 10,
    failuresOnly: false,
  })
  accept(
    @CurrentUser() user: { id: string },
    @Body() dto: AcceptBrandInviteDto,
  ) {
    return this.service.accept(user.id, dto.token);
  }
  @Delete('brand/:brandId/members/:id') @BrandRole('OWNER') remove(
    @Param('brandId', ParseUUIDPipe) brandId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.service.removeMember(brandId, user.id, id);
  }
}
