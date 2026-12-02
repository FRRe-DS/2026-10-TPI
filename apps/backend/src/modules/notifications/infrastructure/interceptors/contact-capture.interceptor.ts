import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { AuthenticatedIdentity } from '../../../../common/auth/auth.types';
import { ContactDirectoryService } from '../../application/contact-directory.service';

/**
 * Recuerda en la agenda de M8 el email que trae el token verificado de un CLIENTE o
 * CONDUCTOR cuando llama a M8 (por ejemplo, al generar su QR o crear un ticket).
 * Es el propio usuario quien informa su contacto: M8 no consulta a otro módulo.
 * No bloquea ni altera la respuesta.
 */
@Injectable()
export class ContactCaptureInterceptor implements NestInterceptor {
  constructor(private readonly contactDirectory: ContactDirectoryService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const user = context.switchToHttp().getRequest()?.user as
        | AuthenticatedIdentity
        | undefined;
      if (user?.authenticated && user.email) {
        void this.contactDirectory.rememberFromIdentity(user).catch(() => undefined);
      }
    }
    return next.handle();
  }
}
