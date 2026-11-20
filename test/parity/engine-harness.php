<?php
// Parity harness: runs the PHP nutrition engine over fixtures and prints JSON.
spl_autoload_register(function ($class) {
    $prefix = 'App\\Libraries\\Nutrition\\';
    if (strncmp($class, $prefix, strlen($prefix)) !== 0) return;
    $file = 'C:/Mannschaft_Projects/eatprotein/eatprotein-api/api/app/Libraries/Nutrition/' . str_replace('\\', '/', substr($class, strlen($prefix))) . '.php';
    if (is_file($file)) require $file;
});

use App\Libraries\Nutrition\Engine\HealthScore;
use App\Libraries\Nutrition\Engine\Additives;
use App\Libraries\Nutrition\Engine\ProteinCalculator;
use App\Libraries\Nutrition\Engine\Targets;
use App\Libraries\Nutrition\Engine\StoreCategory;
use App\Libraries\Nutrition\Engine\KitContents;
use App\Libraries\Nutrition\Engine\Diet;
use App\Libraries\Nutrition\Engine\Benefits;

ini_set('serialize_precision', '-1');
$fixtures = json_decode(file_get_contents($argv[1]), true);
$mode = $argv[2] ?? 'health';
$out = [];
foreach ($fixtures as $i => $f) {
    if ($mode === 'health') {
        $r = HealthScore::report($f);
        $out[] = [$r, HealthScore::report($f, 'EP-NUT-2.1'), HealthScore::badge($r), Benefits::forProduct($r, $f['per100'], $f['transFat'] ?? null)];
    } elseif ($mode === 'text') {
        $text = (string) ($f['ingredients'] ?? '');
        $out[] = [
            Additives::extract($text),
            Additives::detectAllergens($text),
            Additives::describeIngredients($text),
            Additives::estimateNova($text, Additives::extract($text)),
            Diet::classify(['name' => $text, 'categoryName' => 'snacks', 'subCategoryName' => null]),
            KitContents::parse($text),
            KitContents::duration($text),
            StoreCategory::hint('fruits & vegetables', ['juices', 'chicken', 'grains', 'milk', 'dry fruits', 'vegetables'][$i % 6], $text),
        ];
    } elseif ($mode === 'calc') {
        $age = 1 + ($i * 7) % 80;
        $weight = 10 + ($i * 13) % 110;
        $height = 80 + ($i * 11) % 120;
        $stage = [null, 'NONE', 'PREGNANT', 'LACTATING', 'BODYBUILDER'][$i % 5];
        $gender = ['MALE', 'FEMALE', 'OTHER'][$i % 3];
        $row = [ProteinCalculator::forPerson($age, $stage, $gender, (float) $weight, (float) $height), ProteinCalculator::personProblems($age, $gender, $stage, (float) $weight, (float) $height)];
        if ($age >= 18) {
            $row[] = Targets::daily(['weightKg' => (float) $weight, 'heightCm' => (float) $height, 'age' => $age, 'gender' => $gender, 'activityLevel' => ['SEDENTARY', 'VERY_ACTIVE', 'MODERATELY_ACTIVE'][$i % 3], 'goal' => ['WEIGHT_LOSS', 'MAINTENANCE', 'MUSCLE_GAIN'][$i % 3], 'lifeStage' => $stage]);
        }
        $out[] = $row;
    }
}
echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
