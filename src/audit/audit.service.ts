import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';

/** Placeholder for persisted audit records in D5. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}
  record(
    data: Prisma.AuditLogUncheckedCreateInput,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    return tx.auditLog.create({ data });
  }
}
