import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Prisma, BrandStatus } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  detectReceiptType,
  MAX_RECEIPT_BYTES,
} from '../ownership/receipt-storage.service';
import { AuditService } from '../audit/audit.service';
import {
  ApplicationDto,
  BrandProfileDto,
  InviteBrandDto,
  ReviewBrandDto,
} from './onboarding.dto';

@Injectable()
export class OnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}
  private async actor(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${id} FOR NO KEY UPDATE`;
    const user = await tx.user.findFirst({
      where: { id, deletedAt: null, status: 'ACTIVE' },
    });
    if (!user) throw new UnauthorizedException();
    return user;
  }
  private async brand(
    tx: Prisma.TransactionClient,
    id: string,
    userId: string,
    owner = false,
    active = true,
  ) {
    await tx.$queryRaw`SELECT id FROM "Brand" WHERE id=${id} FOR UPDATE`;
    const row = await tx.brand.findFirst({
      where: {
        id,
        members: {
          some: { userId, ...(owner ? { role: 'OWNER' as const } : {}) },
        },
      },
    });
    if (!row) throw new NotFoundException('Brand not found');
    if (active && row.status !== 'ACTIVE')
      throw new ForbiddenException('Brand is not active');
    return row;
  }
  private log(
    tx: Prisma.TransactionClient,
    actorId: string,
    brandId: string,
    action: string,
  ) {
    return this.audit.record(
      { actorId, brandId, action, entityType: 'Brand', entityId: brandId },
      tx,
    );
  }
  private async upload(file: Express.Multer.File | undefined, image = false) {
    if (!file)
      throw new BadRequestException('Logo and business document are required');
    const type = detectReceiptType(file.buffer);
    if (
      !type ||
      !file.size ||
      file.size > MAX_RECEIPT_BYTES ||
      (image && !type.mime.startsWith('image/'))
    )
      throw new BadRequestException('Unsupported or oversized file');
    const path = `brand-applications/${randomUUID()}.${type.ext}`;
    await this.storage.put(path, file.buffer, type.mime);
    return { path, mime: type.mime };
  }
  private async cleanup(paths: string[]) {
    for (const path of paths)
      try {
        await this.storage.delete(path);
      } catch {
        await this.prisma.accountDeletionTask.create({
          data: { receiptPaths: [path] },
        });
      }
  }
  async apply(
    userId: string,
    dto: ApplicationDto,
    logo: Express.Multer.File | undefined,
    document: Express.Multer.File | undefined,
  ) {
    const paths: string[] = [];
    try {
      const image = await this.upload(logo, true);
      paths.push(image.path);
      const proof = await this.upload(document);
      paths.push(proof.path);
      return await this.prisma.$transaction(async (tx) => {
        await this.actor(tx, userId);
        const brand = await tx.brand.create({
          data: {
            ...dto,
            name: dto.name.trim(),
            contactEmail: dto.contactEmail.toLowerCase(),
            status: 'PENDING',
            applicationLogoPath: image.path,
            businessDocumentPath: proof.path,
            businessDocumentMimeType: proof.mime,
            members: { create: { userId, role: 'OWNER' } },
          },
          select: { id: true, status: true },
        });
        await this.log(tx, userId, brand.id, 'brand.applied');
        return brand;
      });
    } catch (error) {
      await this.cleanup(paths);
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException('Brand name already exists');
      throw error;
    }
  }
  mine(userId: string) {
    return this.prisma.brand.findMany({
      where: { members: { some: { userId, role: 'OWNER' } } },
      select: {
        id: true,
        name: true,
        status: true,
        reviewReason: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }
  async profile(id: string, userId: string) {
    const row = await this.prisma.brand.findFirst({
      where: { id, members: { some: { userId } } },
      select: {
        id: true,
        name: true,
        description: true,
        status: true,
        contactName: true,
        contactEmail: true,
        contactPhone: true,
        websiteUrl: true,
        reviewReason: true,
      },
    });
    if (!row) throw new NotFoundException();
    return row;
  }
  async edit(
    id: string,
    userId: string,
    dto: BrandProfileDto,
    resubmit = false,
    files?: { logo?: Express.Multer.File[]; document?: Express.Multer.File[] },
  ) {
    const uploaded: string[] = [];
    try {
      const logo = files?.logo?.[0]
        ? await this.upload(files.logo[0], true)
        : undefined;
      if (logo) uploaded.push(logo.path);
      const document = files?.document?.[0]
        ? await this.upload(files.document[0])
        : undefined;
      if (document) uploaded.push(document.path);
      return await this.prisma.$transaction(async (tx) => {
        await this.actor(tx, userId);
        const brand = await this.brand(tx, id, userId, true, !resubmit);
        if (resubmit && brand.status !== 'REJECTED')
          throw new ConflictException(
            'Only rejected applications can be resubmitted',
          );
        await tx.brand.update({
          where: { id },
          data: {
            ...dto,
            ...(logo ? { applicationLogoPath: logo.path } : {}),
            ...(document
              ? {
                  businessDocumentPath: document.path,
                  businessDocumentMimeType: document.mime,
                }
              : {}),
            ...(dto.name ? { name: dto.name.trim() } : {}),
            ...(dto.contactEmail
              ? { contactEmail: dto.contactEmail.toLowerCase() }
              : {}),
            ...(resubmit
              ? { status: 'PENDING', reviewReason: null, reviewedAt: null }
              : {}),
          },
        });
        const oldFiles = [
          ...(logo && brand.applicationLogoPath
            ? [brand.applicationLogoPath]
            : []),
          ...(document && brand.businessDocumentPath
            ? [brand.businessDocumentPath]
            : []),
        ];
        if (oldFiles.length)
          await tx.accountDeletionTask.create({
            data: { receiptPaths: oldFiles },
          });
        await this.log(
          tx,
          userId,
          id,
          resubmit ? 'brand.resubmitted' : 'brand.updated',
        );
        return { success: true };
      });
    } catch (error) {
      await this.cleanup(uploaded);
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException('Brand name already exists');
      throw error;
    }
  }
  async adminDetail(id: string) {
    const brand = await this.prisma.brand.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        description: true,
        status: true,
        contactName: true,
        contactEmail: true,
        contactPhone: true,
        websiteUrl: true,
        reviewReason: true,
        reviewedAt: true,
        createdAt: true,
      },
    });
    if (!brand) throw new NotFoundException();
    return brand;
  }
  adminList() {
    return this.prisma.brand.findMany({
      take: 100,
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        status: true,
        contactName: true,
        contactEmail: true,
        reviewReason: true,
        createdAt: true,
      },
    });
  }
  async file(id: string, kind: 'logo' | 'document') {
    const brand = await this.prisma.brand.findUnique({ where: { id } });
    const key =
      kind === 'logo'
        ? brand?.applicationLogoPath
        : brand?.businessDocumentPath;
    if (!key) throw new NotFoundException();
    return this.storage.signedLink(key, {
      contentType:
        kind === 'logo'
          ? 'application/octet-stream'
          : brand!.businessDocumentMimeType!,
      fileName: kind,
    });
  }
  async review(id: string, actorId: string, dto: ReviewBrandDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.actor(tx, actorId);
      await tx.$queryRaw`SELECT id FROM "Brand" WHERE id=${id} FOR UPDATE`;
      const row = await tx.brand.findUnique({ where: { id } });
      if (!row) throw new NotFoundException();
      const transitions: Record<
        ReviewBrandDto['action'],
        [BrandStatus, BrandStatus]
      > = {
        approve: ['PENDING', 'ACTIVE'],
        reject: ['PENDING', 'REJECTED'],
        suspend: ['ACTIVE', 'SUSPENDED'],
        reinstate: ['SUSPENDED', 'ACTIVE'],
      };
      const [from, to] = transitions[dto.action];
      if (row.status !== from)
        throw new ConflictException('Invalid brand status transition');
      if (
        to === 'ACTIVE' &&
        !(await tx.brandMember.count({
          where: {
            brandId: id,
            role: 'OWNER',
            user: { deletedAt: null, status: 'ACTIVE' },
          },
        }))
      )
        throw new ConflictException('An active owner is required');
      await tx.brand.update({
        where: { id },
        data: { status: to, reviewReason: dto.reason, reviewedAt: new Date() },
      });
      await this.log(tx, actorId, id, `brand.${dto.action}`);
      return { success: true };
    });
  }
  members(brandId: string) {
    return this.prisma.brandMember.findMany({
      where: { brandId },
      select: {
        id: true,
        userId: true,
        role: true,
        createdAt: true,
        user: { select: { name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
  }
  async invite(brandId: string, userId: string, dto: InviteBrandDto) {
    if (Boolean(dto.email) === Boolean(dto.phone))
      throw new BadRequestException('Provide exactly one contact');
    const token = randomBytes(32).toString('hex');
    const result = await this.prisma.$transaction(async (tx) => {
      await this.actor(tx, userId);
      await this.brand(tx, brandId, userId, true);
      const invite = await tx.brandInvite.create({
        data: {
          brandId,
          email: dto.email?.toLowerCase(),
          phone: dto.phone,
          role: dto.role,
          tokenHash: createHash('sha256').update(token).digest('hex'),
          invitedById: userId,
          expiresAt: new Date(Date.now() + 7 * 86400000),
        },
        select: { id: true, expiresAt: true },
      });
      await this.log(tx, userId, brandId, 'brand.invited');
      return invite;
    });
    return { ...result, token };
  }
  async accept(userId: string, token: string) {
    return this.prisma.$transaction(async (tx) => {
      const user = await this.actor(tx, userId);
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const initial = await tx.brandInvite.findUnique({ where: { tokenHash } });
      if (!initial) throw new NotFoundException('Invalid invitation');
      await tx.$queryRaw`SELECT id FROM "Brand" WHERE id=${initial.brandId} FOR UPDATE`;
      const invite = await tx.brandInvite.findUnique({
        where: { tokenHash },
        include: { brand: true },
      });
      if (
        !invite ||
        invite.acceptedAt ||
        invite.revokedAt ||
        invite.expiresAt <= new Date()
      )
        throw new ConflictException('Invitation unavailable');
      if (invite.brand.status !== 'ACTIVE') throw new ForbiddenException();
      if (
        !(
          invite.email &&
          user.emailVerified &&
          invite.email.toLowerCase() === user.email?.toLowerCase()
        ) &&
        !(invite.phone && user.phoneVerified && invite.phone === user.phone)
      )
        throw new ForbiddenException('Verify the invited contact first');
      await tx.brandMember.upsert({
        where: { brandId_userId: { brandId: invite.brandId, userId } },
        create: { brandId: invite.brandId, userId, role: invite.role },
        update: {},
      });
      await tx.brandInvite.update({
        where: { id: invite.id },
        data: { acceptedAt: new Date(), acceptedById: userId },
      });
      await this.log(tx, userId, invite.brandId, 'brand.invite.accepted');
      return { success: true };
    });
  }
  async removeMember(brandId: string, userId: string, memberId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.actor(tx, userId);
      await this.brand(tx, brandId, userId, true);
      const member = await tx.brandMember.findFirst({
        where: { id: memberId, brandId },
      });
      if (!member) throw new NotFoundException();
      if (
        member.role === 'OWNER' &&
        (await tx.brandMember.count({
          where: {
            brandId,
            role: 'OWNER',
            user: { deletedAt: null, status: 'ACTIVE' },
          },
        })) <= 1
      )
        throw new ConflictException('The last owner cannot be removed');
      await tx.brandMember.delete({ where: { id: memberId } });
      await this.log(tx, userId, brandId, 'brand.member.removed');
      return { success: true };
    });
  }
}
