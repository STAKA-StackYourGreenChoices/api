import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BrandMemberRole, BrandStatus } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';

export const BRAND_ROLE_KEY = 'brandRole';

export interface BrandAccessRequest {
  user?: { id: string };
  params: { brandId?: string };
  brandMembership?: {
    id: string;
    brandId: string;
    userId: string;
    role: BrandMemberRole;
  };
}

/** Membership is always read from the database, never trusted from a JWT or body. */
@Injectable()
export class BrandMemberGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<BrandAccessRequest>();
    if (!req.user?.id) throw new UnauthorizedException();
    const brandId = req.params.brandId;
    if (typeof brandId !== 'string' || !brandId)
      throw new NotFoundException('Brand not found');
    const membership = await this.prisma.brandMember.findFirst({
      where: {
        brandId,
        userId: req.user.id,
        user: { deletedAt: null, status: 'ACTIVE' },
      },
      select: {
        id: true,
        brandId: true,
        userId: true,
        role: true,
        brand: { select: { status: true } },
      },
    });
    // Check membership before status: outsiders must not learn whether a brand exists.
    if (!membership) throw new NotFoundException('Brand not found');
    if (membership.brand.status !== BrandStatus.ACTIVE)
      throw new ForbiddenException('Brand is not active');
    const required = this.reflector.getAllAndOverride<
      BrandMemberRole | undefined
    >(BRAND_ROLE_KEY, [context.getHandler(), context.getClass()]);
    if (
      required === BrandMemberRole.OWNER &&
      membership.role !== BrandMemberRole.OWNER
    )
      throw new ForbiddenException('Brand owner access required');
    const { brand, ...access } = membership;
    void brand;
    req.brandMembership = access;
    return true;
  }
}
