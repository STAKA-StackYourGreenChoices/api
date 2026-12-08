import { Global, Module } from '@nestjs/common';
import { PointsService } from './points.service';
import { AuditModule } from '../audit/audit.module';
import { PointsController } from './points.controller';

@Global()
@Module({
  imports: [AuditModule],
  controllers: [PointsController],
  providers: [PointsService],
  exports: [PointsService],
})
export class PointsModule {}
