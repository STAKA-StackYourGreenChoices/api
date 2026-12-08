import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { BrandMemberRole } from '../../generated/prisma';
import { BRAND_ROLE_KEY, BrandMemberGuard } from './brand-member.guard';

/** OWNER restricts a route to owners; MEMBER allows both members and owners. */
export const BrandRole = (role: BrandMemberRole) =>
  applyDecorators(
    SetMetadata(BRAND_ROLE_KEY, role),
    UseGuards(BrandMemberGuard),
  );
