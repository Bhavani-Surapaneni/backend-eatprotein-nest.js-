import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { Transporter } from 'nodemailer';
import { AppConfig } from '../../config/app-config';

/**
 * Outgoing email over SMTP (the PHP used CodeIgniter's Email class with a
 * Gmail account whose password was written in the source; it now comes from
 * SMTP_* settings).
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null | undefined;

  constructor(private readonly config: AppConfig) {}

  /** Sends an HTML email; resolves false (logged) when SMTP is not configured or sending fails. */
  async sendHtml(to: string[], subject: string, html: string): Promise<boolean> {
    const transporter = this.transport();
    if (!transporter || !to.length) {
      this.logger.warn(`Email "${subject}" not sent: SMTP or recipients not configured`);
      return false;
    }
    try {
      await transporter.sendMail({
        from: { name: this.config.mail.fromName, address: this.config.mail.from },
        to: to.join(', '),
        subject,
        html,
      });
      return true;
    } catch (error) {
      this.logger.error(`Email "${subject}" failed: ${(error as Error).message}`);
      return false;
    }
  }

  private transport(): Transporter | null {
    if (this.transporter !== undefined) return this.transporter;
    const { host, port, user, password, secure } = this.config.mail;
    this.transporter = host && user && password
      ? nodemailer.createTransport({ host, port, secure, requireTLS: !secure, auth: { user, pass: password } })
      : null;
    return this.transporter;
  }
}
