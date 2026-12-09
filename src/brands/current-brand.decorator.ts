import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { BrandMemberRole } from '../../generated/prisma';
import type { BrandAccessRequest } from './brand-member.guard';

/** The signed-in user's membership of the :brandId in the URL (set by BrandMemberGuard). */
export interface BrandAccess {
  brandId: string;
  role: BrandMemberRole;
}

export const CurrentBrand = createParamDecorator(
  (_data: unknown, context: ExecutionContext): BrandAccess => {
    const request = context.switchToHttp().getRequest<BrandAccessRequest>();
    const membership = request.brandMembership!;
    return { brandId: membership.brandId, role: membership.role };
  },
);
