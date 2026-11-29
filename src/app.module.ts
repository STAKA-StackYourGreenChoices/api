import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JobsModule } from './jobs/jobs.module';
import { OtpModule } from './otp/otp.module';
import { TooManyAttemptsFilter } from './rate-limit/too-many-attempts.exception';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { BrandsModule } from './brands/brands.module';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { RolesGuard } from './auth/guards/roles.guard';
import { HealthModule } from './health/health.module';
import { MailModule } from './mail/mail.module';
import { OrdersModule } from './orders/orders.module';
import { OwnershipModule } from './ownership/ownership.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProductsModule } from './products/products.module';
import { PublicApiModule } from './public-api/public-api.module';
import { ReceiptAnalysisModule } from './receipt-analysis/receipt-analysis.module';
import { RewardsModule } from './rewards/rewards.module';
import { SharingModule } from './sharing/sharing.module';
import { StorageModule } from './storage/storage.module';
import { DigitalCardsModule } from './digital-cards/digital-cards.module';
import { UsersModule } from './users/users.module';
import { AuditModule } from './audit/audit.module';
import { EventsModule } from './events/events.module';
import { MeModule } from './me/me.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PointsModule } from './points/points.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true }),
    JobsModule,
    PrismaModule,
    StorageModule,
    PublicApiModule,
    ReceiptAnalysisModule,
    RewardsModule,
    MailModule,
    HealthModule,
    OrdersModule,
    BrandsModule,
    ProductsModule,
    DigitalCardsModule,
    OwnershipModule,
    SharingModule,
    UsersModule,
    AuthModule,
    MeModule,
    AuditModule,
    EventsModule,
    NotificationsModule,
    PointsModule,
    OtpModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_FILTER, useClass: TooManyAttemptsFilter },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
