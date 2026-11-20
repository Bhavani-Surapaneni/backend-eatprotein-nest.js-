import { Module } from '@nestjs/common';
import { UserAddressController, UserController } from './user.controllers';
import { UserService } from './user.service';

/** Users (sign-up, login, profile, wallet) and their addresses. */
@Module({
  controllers: [UserController, UserAddressController],
  providers: [UserService],
  exports: [UserService],
})
export class UserModule {}
