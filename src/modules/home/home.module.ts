import { All, Controller, Header, Module } from '@nestjs/common';
import { SkipApiKey } from '../../common/http/legacy-route.decorator';
import { DashboardController, DashboardService, HomeController } from './home.controllers';

/** `GET /` → Home::index (Routes.php: $routes->get('/', 'Home::index')). */
@SkipApiKey()
@Controller()
export class RootController {
  @All('/')
  @Header('Content-Type', 'text/html; charset=UTF-8')
  index() {
    return '<!DOCTYPE html><html><head><title>EatProtein API</title></head><body><h1>EatProtein API</h1></body></html>';
  }
}

@Module({
  controllers: [RootController, HomeController, DashboardController],
  providers: [DashboardService],
})
export class HomeModule {}
