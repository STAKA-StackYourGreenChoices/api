import { Global, Module } from '@nestjs/common';
import { PointsService } from './points.service';
import { AuditModule } from '../audit/audit.module';

@Global()
@Module({
  imports: [AuditModule],
  providers: [PointsService],
  exports: [PointsService],
})
export class PointsModule {}
