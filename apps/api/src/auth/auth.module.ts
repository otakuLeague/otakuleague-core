import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Clock, Random } from '../common/clock-and-random.module';
import type { EnvironmentVariables } from '../config/environment';
import { PrismaModule } from '../prisma/prisma.module';
import { Argon2id, NodeArgon2id } from './argon2id';
import { AuthController } from './auth.controller';
import {
  AuthCleanupAlerts,
  AuthCleanupScheduler,
  SentryAuthCleanupAlerts,
} from './auth-cleanup.scheduler';
import { AuthCleanupService } from './auth-cleanup.service';
import { AuthEmailDispatcher } from './auth-email-dispatcher';
import { AuthRateLimiter } from './auth-rate-limiter';
import { AuthSecrets, EnvironmentAuthSecrets } from './auth-secrets';
import { CredentialGuard } from './credential.guard';
import {
  EmailBudget,
  EmailBudgetAlerts,
  SentryEmailBudgetAlerts,
} from './email-budget';
import { EmailSender, emailSenderFor } from './email-sender';
import { EmailVerificationController } from './email-verification.controller';
import { EmailVerificationService } from './email-verification.service';
import { HashSlots } from './hash-slots';
import { MeController } from './me.controller';
import { PasswordChangeService } from './password-change.service';
import { PasswordHasher } from './password-hasher';
import { PasswordRehasher } from './password-rehasher';
import { PasswordResetController } from './password-reset.controller';
import { PasswordResetService } from './password-reset.service';
import { SessionGuard } from './session.guard';
import { SessionService } from './session.service';
import { SignInService } from './sign-in.service';
import { SignUpService } from './sign-up.service';
import { UsernameAvailabilityController } from './username-availability.controller';

@Module({
  imports: [PrismaModule],
  controllers: [
    MeController,
    AuthController,
    EmailVerificationController,
    UsernameAvailabilityController,
    PasswordResetController,
  ],
  providers: [
    SessionService,
    SessionGuard,
    PasswordHasher,
    PasswordRehasher,
    HashSlots,
    { provide: Argon2id, useClass: NodeArgon2id },
    { provide: AuthSecrets, useClass: EnvironmentAuthSecrets },
    AuthRateLimiter,
    CredentialGuard,
    SignInService,
    SignUpService,
    EmailVerificationService,
    PasswordResetService,
    PasswordChangeService,
    AuthEmailDispatcher,
    EmailBudget,
    { provide: EmailBudgetAlerts, useClass: SentryEmailBudgetAlerts },
    {
      provide: EmailSender,
      inject: [ConfigService, Clock, Random],
      useFactory: (
        config: ConfigService<EnvironmentVariables, true>,
        clock: Clock,
        random: Random,
      ) =>
        emailSenderFor(
          {
            nodeEnv: config.get('NODE_ENV', { infer: true }),
            provider: config.get('EMAIL_PROVIDER', { infer: true }),
            smtpPort: config.get('MAILPIT_SMTP_PORT', { infer: true }),
            webPublicUrl: config.get('WEB_PUBLIC_URL', { infer: true }),
          },
          clock,
          random,
        ),
    },
    AuthCleanupService,
    AuthCleanupScheduler,
    { provide: AuthCleanupAlerts, useClass: SentryAuthCleanupAlerts },
  ],
  exports: [PasswordHasher],
})
export class AuthModule {}
