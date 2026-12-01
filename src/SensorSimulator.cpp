#include "../include/SensorSimulator.hpp"
#include "../include/Logger.hpp"
#include <algorithm>
#include <cmath>

// 1. Uye - Simulasyon Gelistirici (SensorSimulator)
// Arac fizigi, serit takibi, on arac / cut-in ve yol olaylarini simule eder.

namespace {
constexpr double SERIT_GENISLIGI_M = 3.6; // bir seridin genisligi (metre)
}

SensorSimulator::SensorSimulator()
    : m_rng(std::random_device{}()) {
    resetState();
}

void SensorSimulator::resetState() {
    std::lock_guard<std::mutex> lock(m_mutex);

    // serit sayisi 3 veya 5 degilse varsayilan olarak 3 yap
    if (m_data.lane_count != 3 && m_data.lane_count != 5) {
        m_data.lane_count = 3;
    }

    // baslangic hizi, tabela ve orta serit degerleri
    m_data.speed_kmh = 65.0;
    m_data.speed_limit = 70;
    m_data.radar_distance = 48.0;
    m_data.ego_lane = 0;
    m_data.lane_offset = 0.0;
    m_data.ego_lateral_pos = 0.0;
    m_data.signaled_lane_change_active = false;

    // onumuzdeki aracin baslangic hizi ve konumu
    m_leadCarSpeed = 52.0;
    m_data.lead_car_speed_kmh = m_leadCarSpeed;
    m_leadTargetLane = 0;
    m_data.lead_lateral_pos = 0.0;
    m_data.lead_in_ego_lane = true;
    m_data.cut_in_active = false;
    m_data.cut_in_direction = "Yok";

    m_data.obstacle_type = "Yok";
    m_data.obstacle_distance = 100.0;

    // pedal, direksiyon ve sinyal durumlari
    m_data.is_gas_pressed = false;
    m_data.is_brake_pressed = false;
    m_data.steer_left = false;
    m_data.steer_right = false;
    m_data.left_signal = false;
    m_data.right_signal = false;

    // ACC ve AEB durumlarini sifirla
    m_data.acc_enabled = false;
    m_data.acc_set_speed = 70.0;
    m_aebBrakeActive = false;
    m_accThrottleDemand = 0.0;
    m_accBrakeDemand = 0.0;

    // rastgele olay sayaclarini sifirla
    m_cutInBannerTimer = 0.0;
    m_autoCutInTimer = 0.0;
    m_nextCutInInterval = 14.0;
    m_obstacleTimer = 0.0;
    m_nextObstacleInterval = 10.0;
    m_speedLimitTimer = 0.0;
    m_nextSpeedLimitInterval = 16.0;
    m_laneDriftTimer = 0.0;
    m_targetLaneDrift = 0.0;

    Logger::getInstance().log("SENSOR", "Simulasyon sifirlandi (Merkez serit aktif).");
}

void SensorSimulator::update(double dt_seconds) {
    // dt hataliysa veya cok buyukse (ornegin program durakladiysa) fizigi bozmasin
    if (!std::isfinite(dt_seconds) || dt_seconds <= 0.0) {
        return;
    }
    dt_seconds = std::min(dt_seconds, 0.2);

    std::lock_guard<std::mutex> lock(m_mutex);

    // 1. Arac hiz fizigi (ivmelenme, fren, ACC ve surtunme)
    const double GAZ_IVMESI = 15.0;       // gaza basinca ivme (km/s^2)
    const double FREN_IVMESI = 36.0;      // frene basinca yavaslama (km/s^2)
    const double AEB_IVMESI = 44.0;       // acil frende maksimum yavaslama
    const double SURTUNME_IVMESI = 2.2;   // gaz yokken dogal yavaslama
    const double MAKS_HIZ = 150.0;

    // oncelik: AEB > surucu freni > gaz > ACC > serbest yavaslama
    if (m_aebBrakeActive) {
        m_data.speed_kmh -= AEB_IVMESI * dt_seconds;
    } else if (m_data.is_brake_pressed) {
        m_data.speed_kmh -= FREN_IVMESI * dt_seconds;
        if (m_data.speed_kmh <= 0.0) {
            m_data.speed_kmh = 0.0;
        }
    } else if (m_data.is_gas_pressed) {
        m_data.speed_kmh += GAZ_IVMESI * dt_seconds;
    } else if (m_data.acc_enabled && (m_accBrakeDemand > 0.0 || m_accThrottleDemand > 0.0)) {
        if (m_accBrakeDemand > 0.0) {
            m_data.speed_kmh -= (FREN_IVMESI * m_accBrakeDemand) * dt_seconds;
        } else if (m_accThrottleDemand > 0.0) {
            m_data.speed_kmh += (GAZ_IVMESI * m_accThrottleDemand) * dt_seconds;
        }
    } else {
        // hiz arttikca hava direnci de artsin
        double havaDirenci = (m_data.speed_kmh / 100.0) * 1.1;
        m_data.speed_kmh -= (SURTUNME_IVMESI + havaDirenci) * dt_seconds;
    }

    m_data.speed_kmh = std::clamp(m_data.speed_kmh, 0.0, MAKS_HIZ);

    // km/s -> m/s donusumu ve bu adimda alinan mesafe
    double aracHizi_ms = m_data.speed_kmh / 3.6;
    double alinanYol_m = aracHizi_ms * dt_seconds;

    // 2. Serit degistirme ve serit ici kayma hesabi
    const int maxLane = (m_data.lane_count - 1) / 2;
    const double SERIT_DEGISTIRME_HIZI = 1.45; // A/D ile saga-sola kayma hizi (m/s)
    const double SERIT_TOPARLAMA_HIZI = m_data.signaled_lane_change_active ? 1.05 : 0.55;

    if (m_data.steer_left) {
        m_data.lane_offset -= SERIT_DEGISTIRME_HIZI * dt_seconds;
        m_targetLaneDrift = 0.0;
        // serit cizgisini gecince sol seride gec, en soldaysa yoldan tasmasin
        if (m_data.ego_lane > -maxLane) {
            if (m_data.lane_offset <= -(SERIT_GENISLIGI_M * 0.5)) {
                m_data.ego_lane -= 1;
                m_data.lane_offset += SERIT_GENISLIGI_M;
                m_data.signaled_lane_change_active = m_data.left_signal;
                Logger::getInstance().log("SENSOR", "Sol seride gecildi (Serit: " + std::to_string(m_data.ego_lane) + ")");
            }
        } else if (m_data.lane_offset < -1.25) {
            m_data.lane_offset = -1.25;
        }
    } else if (m_data.steer_right) {
        m_data.lane_offset += SERIT_DEGISTIRME_HIZI * dt_seconds;
        m_targetLaneDrift = 0.0;
        // serit cizgisini gecince sag seride gec, en sagdaysa yoldan tasmasin
        if (m_data.ego_lane < maxLane) {
            if (m_data.lane_offset >= (SERIT_GENISLIGI_M * 0.5)) {
                m_data.ego_lane += 1;
                m_data.lane_offset -= SERIT_GENISLIGI_M;
                m_data.signaled_lane_change_active = m_data.right_signal;
                Logger::getInstance().log("SENSOR", "Sag seride gecildi (Serit: " + std::to_string(m_data.ego_lane) + ")");
            }
        } else if (m_data.lane_offset > 1.25) {
            m_data.lane_offset = 1.25;
        }
    } else {
        // direksiyona basilmiyorken araci ortaya toparla;
        // arada sirada LDW'yi test etmek icin hafif saga/sola kayma uret
        if (m_data.speed_kmh > 20.0) {
            m_laneDriftTimer += dt_seconds;
            if (m_laneDriftTimer >= 24.0) {
                m_laneDriftTimer = 0.0;
                std::uniform_int_distribution<int> yonSecimi(0, 2);
                int secim = yonSecimi(m_rng);
                if (secim == 0) m_targetLaneDrift = -0.66;
                else if (secim == 1) m_targetLaneDrift = 0.66;
                else m_targetLaneDrift = 0.0;
            } else if (m_laneDriftTimer >= 3.5) {
                m_targetLaneDrift = 0.0;
            }
        } else {
            m_targetLaneDrift = 0.0;
        }

        double fark = m_targetLaneDrift - m_data.lane_offset;
        double adim = SERIT_TOPARLAMA_HIZI * dt_seconds;
        if (std::abs(fark) <= adim) {
            m_data.lane_offset = m_targetLaneDrift;
        } else {
            m_data.lane_offset += (fark > 0.0 ? adim : -adim);
        }
    }

    m_data.lane_offset = std::clamp(m_data.lane_offset, -1.75, 1.75);
    // sinyalli serit degisiminde arac ortaya oturunca bayragi kapat
    if (m_data.signaled_lane_change_active && std::abs(m_data.lane_offset) <= 0.45) {
        m_data.signaled_lane_change_active = false;
    }
    m_data.ego_lateral_pos = static_cast<double>(m_data.ego_lane) + (m_data.lane_offset / SERIT_GENISLIGI_M);

    // 3. Ondeki arac takibi ve cut-in (yan seritten one cikma) senaryosu
    // yan seritten gelen araci hedef seride yavasca kaydir
    const double CUT_IN_YANAL_HIZ = 0.72; // serit/sn
    double lateralDiff = static_cast<double>(m_leadTargetLane) - m_data.lead_lateral_pos;
    if (std::abs(lateralDiff) <= CUT_IN_YANAL_HIZ * dt_seconds) {
        m_data.lead_lateral_pos = static_cast<double>(m_leadTargetLane);
    } else {
        m_data.lead_lateral_pos += (lateralDiff > 0.0 ? 1.0 : -1.0) * CUT_IN_YANAL_HIZ * dt_seconds;
    }

    if (m_cutInBannerTimer > 0.0) {
        m_cutInBannerTimer -= dt_seconds;
        if (m_cutInBannerTimer <= 0.0) {
            m_cutInBannerTimer = 0.0;
            m_data.cut_in_active = false;
            m_data.cut_in_direction = "Yok";
        }
    }

    // ondeki arac bizim serit hizamizda mi kontrol et
    m_data.lead_in_ego_lane = (std::abs(m_data.lead_lateral_pos - m_data.ego_lateral_pos) < 0.68);
    m_data.lead_car_speed_kmh = m_leadCarSpeed;

    // iki arac arasindaki hiz farkina gore radar mesafesini guncelle
    double ondekiAracHizi_ms = m_leadCarSpeed / 3.6;
    double hizFarki_ms = aracHizi_ms - ondekiAracHizi_ms;
    m_data.radar_distance -= hizFarki_ms * dt_seconds;

    // ayni seritteysek araca carpip icinden gecmemek icin en az 3.5 m mesafe birak
    if (m_data.lead_in_ego_lane && m_data.radar_distance >= 0.0 && m_data.radar_distance < 3.5) {
        m_data.radar_distance = 3.5;
        if (m_data.speed_kmh > m_leadCarSpeed) {
            m_data.speed_kmh = m_leadCarSpeed;
        }
    }

    // sollayip gectiysek veya ondeki arac cok uzaklastiysa ileriye yeni arac olustur
    if ((!m_data.lead_in_ego_lane && m_data.radar_distance < -6.0) ||
        (m_data.lead_in_ego_lane && m_data.radar_distance < 0.0) ||
        m_data.radar_distance > 96.0) {
        std::uniform_real_distribution<double> yeniMesafe(52.0, 78.0);
        std::uniform_real_distribution<double> yeniOndekiHiz(38.0, 58.0);
        m_data.radar_distance = yeniMesafe(m_rng);
        m_leadCarSpeed = yeniOndekiHiz(m_rng);
        m_data.lead_car_speed_kmh = m_leadCarSpeed;
        m_leadTargetLane = m_data.ego_lane;
        m_data.lead_lateral_pos = static_cast<double>(m_leadTargetLane);
        m_data.lead_in_ego_lane = true;
        m_data.cut_in_active = false;
        m_data.cut_in_direction = "Yok";
        m_cutInBannerTimer = 0.0;
    }

    // yol musaitken belli araliklarla yan seritten bir araci onumuze kir
    if (m_data.speed_kmh > 25.0 && m_data.radar_distance > 44.0 && !m_data.cut_in_active) {
        m_autoCutInTimer += dt_seconds;
        if (m_autoCutInTimer >= m_nextCutInInterval) {
            m_autoCutInTimer = 0.0;
            std::uniform_real_distribution<double> nextInterval(16.0, 24.0);
            m_nextCutInInterval = nextInterval(m_rng);

            // musait olan sol veya sag seritten baslat
            int startLane = m_data.ego_lane;
            std::uniform_int_distribution<int> sideCoin(0, 1);
            if (sideCoin(m_rng) == 0 && m_data.ego_lane > -maxLane) {
                startLane = m_data.ego_lane - 1;
            } else if (m_data.ego_lane < maxLane) {
                startLane = m_data.ego_lane + 1;
            } else if (m_data.ego_lane > -maxLane) {
                startLane = m_data.ego_lane - 1;
            }

            m_data.lead_lateral_pos = static_cast<double>(startLane);
            m_leadTargetLane = m_data.ego_lane;
            m_data.cut_in_direction = (startLane < m_data.ego_lane) ? "Sol" : "Sag";
            m_data.cut_in_active = true;
            m_cutInBannerTimer = 4.2;

            // uyari verecek kadar yakin ama direkt carpmayacak bir mesafeye koy
            double cutInDist = std::clamp(aracHizi_ms * 1.48, 17.0, 32.0);
            m_data.radar_distance = cutInDist;
            m_leadCarSpeed = std::max(24.0, m_data.speed_kmh - 17.0);
            m_data.lead_car_speed_kmh = m_leadCarSpeed;

            Logger::getInstance().log("SENSOR", "CUT-IN SENARYOSU: " + m_data.cut_in_direction +
                " seritten arac onumuze cikti! (" + std::to_string(static_cast<int>(cutInDist)) +
                "m, " + std::to_string(static_cast<int>(m_leadCarSpeed)) + " km/s)");
        }
    }

    // 4. Yol engelleri (cukur ve tumsek)
    if (m_data.obstacle_type != "Yok") {
        // arac ilerledikce engele olan mesafeyi dusur
        m_data.obstacle_distance -= alinanYol_m;
        if (m_data.obstacle_distance <= 0.0) {
            m_data.obstacle_type = "Yok";
            m_data.obstacle_distance = 100.0;
        }
    } else if (m_data.speed_kmh > 10.0) {
        // engel yoksa suresi dolunca rastgele cukur veya tumsek uret
        m_obstacleTimer += dt_seconds;
        if (m_obstacleTimer >= m_nextObstacleInterval) {
            m_obstacleTimer = 0.0;
            std::uniform_real_distribution<double> sureAraligi(10.0, 16.0);
            std::uniform_real_distribution<double> engelMesafesi(35.0, 55.0);
            std::uniform_int_distribution<int> engelTipiSecimi(0, 1);

            m_nextObstacleInterval = sureAraligi(m_rng);
            m_data.obstacle_distance = engelMesafesi(m_rng);
            m_data.obstacle_type = (engelTipiSecimi(m_rng) == 0) ? "Cukur" : "Tumsek";

            Logger::getInstance().log("SENSOR", "Yol Anomalisi Algilandi: " + m_data.obstacle_type +
                " (" + std::to_string(static_cast<int>(m_data.obstacle_distance)) + "m)");
        }
    }

    // 5. Rastgele hiz siniri tabelasi (50, 70, 90 km/s)
    if (m_data.speed_kmh > 5.0) {
        m_speedLimitTimer += dt_seconds;
        if (m_speedLimitTimer >= m_nextSpeedLimitInterval) {
            m_speedLimitTimer = 0.0;
            std::uniform_real_distribution<double> tabelaSuresi(14.0, 22.0);
            std::uniform_int_distribution<int> tabelaSecimi(0, 2);

            const int hizTabelalari[3] = {50, 70, 90};
            int yeniTabela = hizTabelalari[tabelaSecimi(m_rng)];
            m_nextSpeedLimitInterval = tabelaSuresi(m_rng);

            if (yeniTabela != m_data.speed_limit) {
                m_data.speed_limit = yeniTabela;
                Logger::getInstance().log("SENSOR", "Hiz Siniri Tabelasi Algilandi: " +
                    std::to_string(m_data.speed_limit) + " km/s");
            }
        }
    }
}

// --- Kontrol ve veri erisim fonksiyonlari ---

TelemetryData SensorSimulator::getData() {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_data;
}

void SensorSimulator::applyActuatorCommand(const ActuatorCommand& command) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_aebBrakeActive = command.aeb_brake_active;
    if (command.throttle_override) {
        m_data.is_gas_pressed = false;
    }
    m_accThrottleDemand = std::isfinite(command.acc_throttle_demand)
                              ? std::clamp(command.acc_throttle_demand, 0.0, 1.0)
                              : 0.0;
    m_accBrakeDemand = std::isfinite(command.acc_brake_demand)
                           ? std::clamp(command.acc_brake_demand, 0.0, 1.0)
                           : 0.0;
}

void SensorSimulator::setGasPressed(bool pressed) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_data.is_gas_pressed = pressed;
    if (pressed) {
        m_data.is_brake_pressed = false;
    }
}

void SensorSimulator::setBrakePressed(bool pressed) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_data.is_brake_pressed = pressed;
    if (pressed) {
        // frene basilirsa guvenlik icin ACC kapatilir
        m_data.acc_enabled = false;
        m_accThrottleDemand = 0.0;
        m_accBrakeDemand = 0.0;
    }
}

void SensorSimulator::setAccEnabled(bool enabled) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_data.acc_enabled = enabled;
    if (!enabled) {
        m_accThrottleDemand = 0.0;
        m_accBrakeDemand = 0.0;
    }
    Logger::getInstance().log("SENSOR", "ACC Durumu Guncellendi: " + std::string(enabled ? "Aktif" : "Pasif"));
}

void SensorSimulator::setAccSetSpeed(double speed) {
    if (!std::isfinite(speed)) {
        return;
    }
    std::lock_guard<std::mutex> lock(m_mutex);
    speed = std::clamp(speed, 30.0, 130.0);
    m_data.acc_set_speed = speed;
    Logger::getInstance().log("SENSOR", "ACC Hedef Hizi Ayarlandi: " + std::to_string(static_cast<int>(speed)) + " km/s");
}

void SensorSimulator::setSteerLeft(bool active) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_data.steer_left = active;
    if (active) {
        m_data.steer_right = false;
    }
}

void SensorSimulator::setSteerRight(bool active) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_data.steer_right = active;
    if (active) {
        m_data.steer_left = false;
    }
}

void SensorSimulator::setLeftSignal(bool active) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_data.left_signal = active;
    if (active) {
        m_data.right_signal = false;
    }
}

void SensorSimulator::setRightSignal(bool active) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_data.right_signal = active;
    if (active) {
        m_data.left_signal = false;
    }
}

void SensorSimulator::spawnObstacle(const std::string& type, double distance) {
    // sadece gecerli engel tiplerini kabul et
    if (type != "Cukur" && type != "Tumsek") {
        Logger::getInstance().log("SENSOR", "Gecersiz engel tipi yoksayildi: " + type);
        return;
    }
    double validDistance = std::isfinite(distance) ? std::clamp(distance, 5.0, 200.0) : 40.0;

    std::lock_guard<std::mutex> lock(m_mutex);
    m_data.obstacle_type = type;
    m_data.obstacle_distance = validDistance;
    m_obstacleTimer = 0.0;

    Logger::getInstance().log("SENSOR", "Manuel Engel Olusturuldu: " + type +
        " (" + std::to_string(static_cast<int>(validDistance)) + "m)");
}

void SensorSimulator::setSpeedLimit(int limit) {
    // 0 veya negatif deger gelirse yoksay
    if (limit <= 0) {
        Logger::getInstance().log("SENSOR", "Gecersiz hiz siniri yoksayildi: " + std::to_string(limit));
        return;
    }
    int validLimit = std::clamp(limit, 20, 150);

    std::lock_guard<std::mutex> lock(m_mutex);
    m_data.speed_limit = validLimit;
    m_speedLimitTimer = 0.0;

    Logger::getInstance().log("SENSOR", "Hiz Siniri Manuel Degistirildi: " +
        std::to_string(validLimit) + " km/s");
}

void SensorSimulator::setLaneCount(int count) {
    std::lock_guard<std::mutex> lock(m_mutex);
    // yalnizca 3 veya 5 serit desteklenir
    int validCount = (count == 5) ? 5 : 3;
    m_data.lane_count = validCount;
    int maxLane = (validCount - 1) / 2;
    m_data.ego_lane = std::clamp(m_data.ego_lane, -maxLane, maxLane);
    m_leadTargetLane = std::clamp(m_leadTargetLane, -maxLane, maxLane);
    m_data.lead_lateral_pos = std::clamp(m_data.lead_lateral_pos, static_cast<double>(-maxLane), static_cast<double>(maxLane));
    m_data.ego_lateral_pos = static_cast<double>(m_data.ego_lane) + (m_data.lane_offset / SERIT_GENISLIGI_M);

    Logger::getInstance().log("SENSOR", "Yol Serit Sayisi Ayarlandi: " + std::to_string(validCount) + " Serit");
}

void SensorSimulator::triggerCutIn(const std::string& direction) {
    std::lock_guard<std::mutex> lock(m_mutex);
    const int maxLane = (m_data.lane_count - 1) / 2;

    int startLane = m_data.ego_lane;
    if (direction == "Sol") {
        startLane = (m_data.ego_lane > -maxLane) ? (m_data.ego_lane - 1) : (m_data.ego_lane + 1);
    } else if (direction == "Sag") {
        startLane = (m_data.ego_lane < maxLane) ? (m_data.ego_lane + 1) : (m_data.ego_lane - 1);
    } else {
        std::uniform_int_distribution<int> coin(0, 1);
        if (coin(m_rng) == 0 && m_data.ego_lane > -maxLane) {
            startLane = m_data.ego_lane - 1;
        } else if (m_data.ego_lane < maxLane) {
            startLane = m_data.ego_lane + 1;
        } else {
            startLane = m_data.ego_lane - 1;
        }
    }

    // arac cok yavassa senaryo rahat gorulsun diye hizi 55'e cikar
    if (m_data.speed_kmh < 25.0) {
        m_data.speed_kmh = 55.0;
    }

    double v_ms = m_data.speed_kmh / 3.6;
    double cutInDist = std::clamp(v_ms * 1.42, 16.0, 30.0);

    m_data.lead_lateral_pos = static_cast<double>(startLane);
    m_leadTargetLane = m_data.ego_lane;
    m_data.cut_in_direction = (startLane < m_data.ego_lane) ? "Sol" : "Sag";
    m_data.cut_in_active = true;
    m_cutInBannerTimer = 4.5;
    m_autoCutInTimer = 0.0;

    m_data.radar_distance = cutInDist;
    m_leadCarSpeed = std::max(22.0, m_data.speed_kmh - 18.0);
    m_data.lead_car_speed_kmh = m_leadCarSpeed;
    m_data.lead_in_ego_lane = false;

    Logger::getInstance().log("SENSOR", "MANUEL CUT-IN: " + m_data.cut_in_direction +
        " seritten arac onumuze cikti! (" + std::to_string(static_cast<int>(cutInDist)) +
        "m, Hiz: " + std::to_string(static_cast<int>(m_leadCarSpeed)) + " km/s)");
}
