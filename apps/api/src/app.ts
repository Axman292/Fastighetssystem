import 'reflect-metadata';
import { INestApplication, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import { uploadLimitFor } from './common/file-check';
import cookieParser from 'cookie-parser';
import { AuditController } from './audit/audit.controller';
import { AuthController } from './auth/auth.controller';
import { AccountController } from './auth/account.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { DbErrorsFilter } from './common/db-errors.filter';
import { CompaniesController } from './companies/companies.controller';
import { HealthController } from './health.controller';
import { RegisterController } from './register/register.controller';
import { PropertiesController } from './properties/properties.controller';
import { ObjectsController } from './properties/objects.controller';
import { ImportController } from './properties/import.controller';
import { UsersController } from './users/users.controller';
import { CustomersController } from './customers/customers.controller';
import { ContractsController } from './contracts/contracts.controller';
import { KpiController } from './contracts/kpi.controller';
import { ImportCenterController } from './imports/import-center.controller';
import { BillingRunsController } from './billing/billing-runs.controller';
import { InvoicesController } from './billing/invoices.controller';
import { PaymentsController } from './payments/payments.controller';
import { BankFilesController, BankTransactionsController } from './payments/bank-files.controller';
import { RemindersController } from './payments/reminders.controller';
import { BankConnectionsController } from './payments/bank-connections.controller';
import { LedgerController } from './payments/ledger.controller';
import { ChargesController } from './billing/charges.controller';
import { AccountsController, SuppliersController } from './suppliers/suppliers.controller';
import { SupplierInvoicesController } from './suppliers/supplier-invoices.controller';
import { EconomyController } from './economy/economy.controller';
import { ArticlesController } from './articles/articles.controller';
import { RentAdjustmentsController } from './rent-adjustments/rent-adjustments.controller';
import { ReportsController } from './reports/reports.controller';
import { AccountingController } from './accounting/accounting.controller';
import { CollectionCasesController, LateInterestController, PaymentPlansController, ReferenceRatesController } from './collection/collection.controller';
import { GdprController } from './gdpr/gdpr.controller';
import { OutboxWatch } from './billing/outbox';
import { GdprScheduler } from './gdpr/gdpr-scheduler';
import { WorkOrdersController } from './work-orders/work-orders.controller';
import { PublicWorkOrdersController } from './work-orders/public.controller';
import { ContractAlertsController } from './contracts/alerts.controller';
import { ContractAlertScheduler } from './contracts/alert-digest';
import { InterestsController, PublicInterestController, VacanciesController } from './vacancies/vacancies.controller';
import { MessagesController } from './messages/messages.controller';
import { LettersController } from './messages/letters.controller';
import { NoticesController } from './messages/notices.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { AutogiroController } from './autogiro/autogiro.controller';
import { ComplianceController } from './compliance/compliance.controller';
import { ComplianceAlertScheduler } from './compliance/compliance';
import { KeysController } from './keys/keys.controller';
import { ResponsibilityController } from './responsibility/responsibility.controller';
import { PortalAuthController, PortalController } from './portal/portal.controller';
import { PortalAdminController } from './portal/portal-admin.controller';
import { TasksController } from './tasks/tasks.controller';
import { MyWorkController } from './tasks/my-work.controller';
import { IntelligenceController } from './intelligence/intelligence.controller';
import { AutomationScheduler } from './intelligence/runner';

@Module({
  controllers: [
    HealthController,
    AuthController,
    AccountController,
    CompaniesController,
    RegisterController,
    UsersController,
    AuditController,
    PropertiesController,
    ObjectsController,
    ImportController,
    CustomersController,
    ContractsController,
    KpiController,
    ImportCenterController,
    ChargesController,
    BillingRunsController,
    InvoicesController,
    PaymentsController,
    BankFilesController,
    BankTransactionsController,
    BankConnectionsController,
    RemindersController,
    LedgerController,
    AccountsController,
    SuppliersController,
    SupplierInvoicesController,
    EconomyController,
    ArticlesController,
    RentAdjustmentsController,
    ReportsController,
    AccountingController,
    LateInterestController,
    ReferenceRatesController,
    PaymentPlansController,
    CollectionCasesController,
    GdprController,
    WorkOrdersController,
    PublicWorkOrdersController,
    ContractAlertsController,
    VacanciesController,
    InterestsController,
    PublicInterestController,
    MessagesController,
    LettersController,
    NoticesController,
    DashboardController,
    AutogiroController,
    ComplianceController,
    KeysController,
    ResponsibilityController,
    PortalAuthController,
    PortalController,
    PortalAdminController,
    TasksController,
    MyWorkController,
    IntelligenceController,
  ],
  providers: [
    AuthService,
    GdprScheduler,
    OutboxWatch,
    ContractAlertScheduler,
    ComplianceAlertScheduler,
    AutomationScheduler,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: DbErrorsFilter },
  ],
})
export class AppModule {}

export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'] });
  app.use(cookieParser());
  // Säkerhetsrubriker på API-svar (SECURITY_REVIEW 11). Webbsidorna får sina i apps/web/next.config.ts.
  app.use((_req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  // Gräns för hela uppladdningsanropet innan filerna läses in i minnet (SECURITY_REVIEW 28).
  app.use(
    (
      req: { method: string; path: string; headers: Record<string, string | string[] | undefined> },
      res: { status(code: number): { json(body: unknown): void } },
      next: () => void,
    ) => {
      const type = String(req.headers['content-type'] ?? '');
      if (req.method === 'GET' || !type.toLowerCase().startsWith('multipart/form-data')) return next();
      const length = Number(req.headers['content-length']);
      if (!Number.isFinite(length) || length <= 0) {
        res.status(411).json({ message: 'Uppladdningen saknar storlek. Försök igen.' });
        return;
      }
      const limit = uploadLimitFor(req.path);
      if (length > limit) {
        res.status(413).json({ message: `Filerna är för stora. Högst ${Math.round(limit / 1024 / 1024)} MB per uppladdning.` });
        return;
      }
      next();
    },
  );
  app.getHttpAdapter().getInstance().set('trust proxy', 'loopback');
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  return app;
}
