/*M!999999\- enable the sandbox mode */ 
-- MariaDB dump 10.19  Distrib 10.11.14-MariaDB, for debian-linux-gnu (x86_64)
--
-- Host: localhost    Database: nomad
-- ------------------------------------------------------
-- Server version	10.11.14-MariaDB-0ubuntu0.24.04.1

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!40101 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;

--
-- Table structure for table `adonis_schema`
--

DROP TABLE IF EXISTS `adonis_schema`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `adonis_schema` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(255) NOT NULL,
  `batch` int(11) NOT NULL,
  `migration_time` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=52 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `adonis_schema`
--

LOCK TABLES `adonis_schema` WRITE;
/*!40000 ALTER TABLE `adonis_schema` DISABLE KEYS */;
INSERT INTO `adonis_schema` VALUES
(1,'database/migrations/1751086751801_create_services_table',1,'2026-12-16 18:22:40'),
(2,'database/migrations/1763499145832_update_services_table',1,'2026-12-16 18:22:40'),
(3,'database/migrations/1764912210741_create_curated_collections_table',1,'2026-12-16 18:22:40'),
(4,'database/migrations/1764912270123_create_curated_collection_resources_table',1,'2026-12-16 18:22:40'),
(5,'database/migrations/1768170944482_update_services_add_installation_statuses_table',1,'2026-12-16 18:22:40'),
(6,'database/migrations/1768453747522_update_services_add_icon',1,'2026-12-16 18:22:40'),
(7,'database/migrations/1769097600001_create_benchmark_results_table',1,'2026-12-16 18:22:40'),
(8,'database/migrations/1769097600002_create_benchmark_settings_table',1,'2026-12-16 18:22:40'),
(9,'database/migrations/1769300000001_add_powered_by_and_display_order_to_services',1,'2026-12-16 18:22:40'),
(10,'database/migrations/1769300000002_update_services_friendly_names',1,'2026-12-16 18:22:40'),
(11,'database/migrations/1769324448000_add_builder_tag_to_benchmark_results',1,'2026-12-16 18:22:40'),
(12,'database/migrations/1769400000001_create_installed_tiers_table',1,'2026-12-16 18:22:40'),
(13,'database/migrations/1769400000002_create_kv_store_table',1,'2026-12-16 18:22:40'),
(14,'database/migrations/1769500000001_create_wikipedia_selection_table',1,'2026-12-16 18:22:40'),
(15,'database/migrations/1769646771604_create_create_chat_sessions_table',1,'2026-12-16 18:22:40'),
(16,'database/migrations/1769646798266_create_create_chat_messages_table',1,'2026-12-16 18:22:40'),
(17,'database/migrations/1769700000001_create_zim_file_metadata_table',1,'2026-12-16 18:22:40'),
(18,'database/migrations/1770269324176_add_unique_constraint_to_curated_collection_resources_table',1,'2026-12-16 18:22:40'),
(19,'database/migrations/1770273423670_drop_installed_tiers_table',1,'2026-12-16 18:22:40'),
(20,'database/migrations/1770849108030_create_create_collection_manifests_table',1,'2026-12-16 18:22:40'),
(21,'database/migrations/1770849119787_create_create_installed_resources_table',1,'2026-12-16 18:22:40'),
(22,'database/migrations/1770850092871_create_drop_legacy_curated_tables_table',1,'2026-12-16 18:22:40'),
(23,'database/migrations/1771000000001_add_update_fields_to_services',1,'2026-12-16 18:22:40'),
(24,'database/migrations/1771000000002_pin_latest_service_images',1,'2026-12-16 18:22:40'),
(25,'database/migrations/1771100000001_migrate_kiwix_to_library_mode',1,'2026-12-16 18:22:40'),
(26,'database/migrations/1771200000001_create_map_markers_table',1,'2026-12-16 18:22:40'),
(27,'database/migrations/1771200000002_add_visibility_and_icon_fields_to_map_markers',1,'2026-12-16 18:22:40'),
(28,'database/migrations/1772000000001_add_supply_depot_fields_to_services',1,'2026-12-16 18:22:40'),
(29,'database/migrations/1772000000002_add_user_modified_to_services',1,'2026-12-16 18:22:40'),
(30,'database/migrations/1772000000003_add_app_auto_update_fields_to_services',1,'2026-12-16 18:22:40'),
(31,'database/migrations/1775100000001_create_custom_library_sources_table',1,'2026-12-16 18:22:40'),
(32,'database/migrations/1776000000001_create_kb_ingest_state_table',1,'2026-12-16 18:22:40'),
(33,'database/migrations/1776100000001_create_kb_ratio_registry_table',1,'2026-12-16 18:22:40'),
(34,'database/migrations/1776200000001_add_content_auto_update_fields_to_installed_resources',1,'2026-12-16 18:22:40'),
(35,'database/migrations/1776200000001_add_custom_url_to_services',1,'2026-12-16 18:22:40'),
(36,'database/migrations/1776300000001_deprecate_legacy_kolibri',1,'2026-12-16 18:22:40'),
(37,'database/migrations/1776400000001_add_benchmark_harness_metadata',1,'2026-12-16 18:22:40'),
(38,'database/migrations/1776400000001_add_collection_to_kb_ingest_state',1,'2026-12-16 18:22:40'),
(39,'database/migrations/1776400000001_sunset_meshtastic_daemon',1,'2026-12-16 18:22:40'),
(40,'database/migrations/1776400000002_add_benchmark_score_v2',1,'2026-12-16 18:22:40'),
(41,'database/migrations/1776400000003_add_benchmark_platform_metadata',1,'2026-12-16 18:22:40'),
(42,'database/migrations/1778600000004_create_drug_labels_table',1,'2026-12-16 18:22:40'),
(43,'database/migrations/1778600000006_add_indications_fulltext_index',1,'2026-12-16 18:22:40'),
(44,'database/migrations/1778700000006_add_ingested_at_default_drug_labels',1,'2026-12-16 18:22:40'),
(45,'database/migrations/1778800000001_add_dataset_to_installed_resources_type',1,'2026-12-16 18:22:40'),
(46,'database/migrations/1785468975052_create_add_sources_to_chat_messages_table',1,'2026-12-16 18:22:40'),
(47,'database/migrations/1785712100000_add_active_to_kb_ingest_state',1,'2026-12-16 18:22:40'),
(48,'database/migrations/1786000000001_add_is_link_tile_to_services',1,'2026-12-16 18:22:40'),
(49,'database/migrations/1786000000002_add_link_color_to_services',1,'2026-12-16 18:22:40'),
(50,'database/migrations/1786000000003_restore_ollama_ui_location',1,'2026-12-16 18:22:40'),
(51,'database/migrations/1786000000004_reset_non_wikipedia_selection',1,'2026-12-16 18:22:40');
/*!40000 ALTER TABLE `adonis_schema` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `adonis_schema_versions`
--

DROP TABLE IF EXISTS `adonis_schema_versions`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `adonis_schema_versions` (
  `version` int(10) unsigned NOT NULL,
  PRIMARY KEY (`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `adonis_schema_versions`
--

LOCK TABLES `adonis_schema_versions` WRITE;
/*!40000 ALTER TABLE `adonis_schema_versions` DISABLE KEYS */;
INSERT INTO `adonis_schema_versions` VALUES
(2);
/*!40000 ALTER TABLE `adonis_schema_versions` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `benchmark_results`
--

DROP TABLE IF EXISTS `benchmark_results`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `benchmark_results` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `benchmark_id` varchar(255) NOT NULL,
  `benchmark_type` enum('full','system','ai') NOT NULL,
  `cpu_model` varchar(255) NOT NULL,
  `cpu_cores` int(11) NOT NULL,
  `cpu_threads` int(11) NOT NULL,
  `ram_bytes` bigint(20) NOT NULL,
  `disk_type` enum('ssd','hdd','nvme','unknown') NOT NULL,
  `gpu_model` varchar(255) DEFAULT NULL,
  `cpu_score` float(8,2) NOT NULL,
  `memory_score` float(8,2) NOT NULL,
  `disk_read_score` float(8,2) NOT NULL,
  `disk_write_score` float(8,2) NOT NULL,
  `ai_tokens_per_second` float(8,2) DEFAULT NULL,
  `ai_model_used` varchar(255) DEFAULT NULL,
  `ai_time_to_first_token` float(8,2) DEFAULT NULL,
  `nomad_score` float(8,2) NOT NULL,
  `submitted_to_repository` tinyint(1) DEFAULT 0,
  `submitted_at` timestamp NULL DEFAULT NULL,
  `repository_id` varchar(255) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT NULL,
  `builder_tag` varchar(64) DEFAULT NULL,
  `sysbench_digest` varchar(255) DEFAULT NULL,
  `ollama_version` varchar(255) DEFAULT NULL,
  `cpu_events_single` double DEFAULT NULL,
  `cpu_events_multi` double DEFAULT NULL,
  `cpu_benchmark_threads` int(11) DEFAULT NULL,
  `cpu_total_events` double DEFAULT NULL,
  `cpu_total_time` double DEFAULT NULL,
  `memory_ops_per_sec` double DEFAULT NULL,
  `memory_threads` int(11) DEFAULT NULL,
  `disk_read_mb_per_sec` double DEFAULT NULL,
  `disk_write_mb_per_sec` double DEFAULT NULL,
  `nomad_score_v2` double DEFAULT NULL,
  `run_environment` varchar(255) DEFAULT NULL,
  `storage_path_type` varchar(255) DEFAULT NULL,
  `gpu_compute_detected` tinyint(1) DEFAULT NULL,
  `cpu_architecture` varchar(255) DEFAULT NULL,
  `os_name` varchar(255) DEFAULT NULL,
  `os_version` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `benchmark_results_benchmark_id_unique` (`benchmark_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `benchmark_results`
--

LOCK TABLES `benchmark_results` WRITE;
/*!40000 ALTER TABLE `benchmark_results` DISABLE KEYS */;
/*!40000 ALTER TABLE `benchmark_results` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `benchmark_settings`
--

DROP TABLE IF EXISTS `benchmark_settings`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `benchmark_settings` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `key` varchar(255) NOT NULL,
  `value` text DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `benchmark_settings_key_unique` (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `benchmark_settings`
--

LOCK TABLES `benchmark_settings` WRITE;
/*!40000 ALTER TABLE `benchmark_settings` DISABLE KEYS */;
/*!40000 ALTER TABLE `benchmark_settings` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `chat_messages`
--

DROP TABLE IF EXISTS `chat_messages`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `chat_messages` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `session_id` int(10) unsigned DEFAULT NULL,
  `role` enum('system','user','assistant') NOT NULL,
  `content` text NOT NULL,
  `created_at` timestamp NULL DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT NULL,
  `sources` text DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `chat_messages_session_id_foreign` (`session_id`),
  CONSTRAINT `chat_messages_session_id_foreign` FOREIGN KEY (`session_id`) REFERENCES `chat_sessions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=6 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `chat_messages`
--

LOCK TABLES `chat_messages` WRITE;
/*!40000 ALTER TABLE `chat_messages` DISABLE KEYS */;
INSERT INTO `chat_messages` VALUES
(1,1,'user','How long does a ceramic filter last?','2026-12-16 18:22:45','2026-12-16 18:22:45',NULL),
(2,1,'assistant','Most ceramic candles treat about 7,500 litres — check the \"gauge\" after each cleaning.\nReplace it when it no longer fits the gauge.','2026-12-16 18:22:45','2026-12-16 18:22:45','[{\"title\":\"Water purification\",\"source\":\"wikipedia_en_100_mini_2026-01.zim/A/Water_purification\",\"quoted\":true,\"quote\":\"Ceramic filters can be cleaned and reused.\"}]'),
(3,2,'system','You are Maestro.','2026-12-16 18:22:45','2026-12-16 18:22:45',NULL),
(4,2,'user','What\'s the elevation gain? It\'s O\'Brien\'s route.','2026-12-16 18:22:45','2026-12-16 18:22:45',NULL),
(5,2,'assistant','About 640 m from the trailhead; the last 2 km are the steepest.','2026-12-16 18:22:45','2026-12-16 18:22:45',NULL);
/*!40000 ALTER TABLE `chat_messages` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `chat_sessions`
--

DROP TABLE IF EXISTS `chat_sessions`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `chat_sessions` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `title` varchar(255) NOT NULL,
  `model` varchar(255) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=3 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `chat_sessions`
--

LOCK TABLES `chat_sessions` WRITE;
/*!40000 ALTER TABLE `chat_sessions` DISABLE KEYS */;
INSERT INTO `chat_sessions` VALUES
(1,'Water filter for the cabin','llama3.1:8b','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(2,'Trail to the ridge 🏔️','qwen3:14b','2026-12-16 18:22:45','2026-12-16 18:22:45');
/*!40000 ALTER TABLE `chat_sessions` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `collection_manifests`
--

DROP TABLE IF EXISTS `collection_manifests`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `collection_manifests` (
  `type` varchar(255) NOT NULL,
  `spec_version` varchar(255) NOT NULL,
  `spec_data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`spec_data`)),
  `fetched_at` timestamp NOT NULL,
  PRIMARY KEY (`type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `collection_manifests`
--

LOCK TABLES `collection_manifests` WRITE;
/*!40000 ALTER TABLE `collection_manifests` DISABLE KEYS */;
/*!40000 ALTER TABLE `collection_manifests` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `custom_library_sources`
--

DROP TABLE IF EXISTS `custom_library_sources`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `custom_library_sources` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `base_url` varchar(2048) NOT NULL,
  `is_default` tinyint(1) NOT NULL DEFAULT 0,
  `created_at` timestamp NOT NULL,
  `updated_at` timestamp NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=6 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `custom_library_sources`
--

LOCK TABLES `custom_library_sources` WRITE;
/*!40000 ALTER TABLE `custom_library_sources` DISABLE KEYS */;
INSERT INTO `custom_library_sources` VALUES
(1,'Debian CDN (Global)','https://cdimage.debian.org/mirror/kiwix.org/zim/',1,'2026-12-16 18:22:40','2026-12-16 18:22:40'),
(2,'Your.org (US)','https://ftpmirror.your.org/pub/kiwix/zim/',1,'2026-12-16 18:22:40','2026-12-16 18:22:40'),
(3,'FAU Erlangen (DE)','https://ftp.fau.de/kiwix/zim/',1,'2026-12-16 18:22:40','2026-12-16 18:22:40'),
(4,'Dotsrc (DK)','https://mirrors.dotsrc.org/kiwix/zim/',1,'2026-12-16 18:22:40','2026-12-16 18:22:40'),
(5,'MirrorService (UK)','https://www.mirrorservice.org/sites/download.kiwix.org/zim/',1,'2026-12-16 18:22:40','2026-12-16 18:22:40');
/*!40000 ALTER TABLE `custom_library_sources` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `drug_labels`
--

DROP TABLE IF EXISTS `drug_labels`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `drug_labels` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `set_id` varchar(64) NOT NULL,
  `spl_id` varchar(64) DEFAULT NULL,
  `version` varchar(16) DEFAULT NULL,
  `brand_name` varchar(255) DEFAULT NULL,
  `generic_name` varchar(512) DEFAULT NULL,
  `manufacturer` varchar(512) DEFAULT NULL,
  `product_ndc` varchar(255) DEFAULT NULL,
  `route` varchar(255) DEFAULT NULL,
  `product_type` varchar(32) DEFAULT NULL,
  `searchable_name` varchar(768) DEFAULT NULL,
  `indications` mediumtext DEFAULT NULL,
  `dosage` mediumtext DEFAULT NULL,
  `warnings` mediumtext DEFAULT NULL,
  `boxed_warning` mediumtext DEFAULT NULL,
  `drug_interactions` mediumtext DEFAULT NULL,
  `contraindications` mediumtext DEFAULT NULL,
  `when_using` text DEFAULT NULL,
  `stop_use` text DEFAULT NULL,
  `source_updated_at` varchar(10) DEFAULT NULL,
  `ingested_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_drug_labels_set_id` (`set_id`),
  KEY `idx_drug_labels_product_type` (`product_type`),
  KEY `idx_drug_labels_brand` (`brand_name`),
  KEY `idx_drug_labels_searchable_name` (`searchable_name`),
  FULLTEXT KEY `ft_drug_labels_name` (`searchable_name`),
  FULLTEXT KEY `ft_drug_labels_name_indications` (`searchable_name`,`indications`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `drug_labels`
--

LOCK TABLES `drug_labels` WRITE;
/*!40000 ALTER TABLE `drug_labels` DISABLE KEYS */;
/*!40000 ALTER TABLE `drug_labels` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `installed_resources`
--

DROP TABLE IF EXISTS `installed_resources`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `installed_resources` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `resource_id` varchar(255) NOT NULL,
  `resource_type` enum('zim','map','dataset') NOT NULL,
  `collection_ref` varchar(255) DEFAULT NULL,
  `version` varchar(255) NOT NULL,
  `url` varchar(255) NOT NULL,
  `file_path` varchar(255) NOT NULL,
  `file_size_bytes` bigint(20) DEFAULT NULL,
  `installed_at` timestamp NOT NULL,
  `available_update_version` varchar(255) DEFAULT NULL,
  `available_update_size_bytes` bigint(20) DEFAULT NULL,
  `available_update_first_seen_at` timestamp NULL DEFAULT NULL,
  `auto_update_consecutive_failures` int(11) NOT NULL DEFAULT 0,
  `auto_update_disabled_reason` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `installed_resources_resource_id_resource_type_unique` (`resource_id`,`resource_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `installed_resources`
--

LOCK TABLES `installed_resources` WRITE;
/*!40000 ALTER TABLE `installed_resources` DISABLE KEYS */;
/*!40000 ALTER TABLE `installed_resources` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `kb_ingest_state`
--

DROP TABLE IF EXISTS `kb_ingest_state`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `kb_ingest_state` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `file_path` varchar(512) NOT NULL,
  `state` enum('pending_decision','indexed','browse_only','failed','stalled') NOT NULL DEFAULT 'pending_decision',
  `chunks_embedded` int(11) NOT NULL DEFAULT 0,
  `last_error` text DEFAULT NULL,
  `created_at` timestamp NOT NULL,
  `updated_at` timestamp NOT NULL,
  `collection` varchar(255) DEFAULT NULL,
  `active` tinyint(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `kb_ingest_state_file_path_unique` (`file_path`),
  KEY `kb_ingest_state_collection_index` (`collection`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `kb_ingest_state`
--

LOCK TABLES `kb_ingest_state` WRITE;
/*!40000 ALTER TABLE `kb_ingest_state` DISABLE KEYS */;
/*!40000 ALTER TABLE `kb_ingest_state` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `kb_ratio_registry`
--

DROP TABLE IF EXISTS `kb_ratio_registry`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `kb_ratio_registry` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `pattern` varchar(255) NOT NULL,
  `chunks_per_mb` int(10) unsigned NOT NULL,
  `sample_count` int(11) NOT NULL DEFAULT 0,
  `notes` text DEFAULT NULL,
  `created_at` timestamp NOT NULL,
  `updated_at` timestamp NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `kb_ratio_registry_pattern_unique` (`pattern`)
) ENGINE=InnoDB AUTO_INCREMENT=10 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `kb_ratio_registry`
--

LOCK TABLES `kb_ratio_registry` WRITE;
/*!40000 ALTER TABLE `kb_ratio_registry` DISABLE KEYS */;
INSERT INTO `kb_ratio_registry` VALUES
(1,'devdocs_',1100,0,'Heuristic seed: dense API references','2026-12-16 18:22:40','2026-12-16 18:22:40'),
(2,'wikipedia_en_simple_',270,0,'Heuristic seed: Simple English Wikipedia','2026-12-16 18:22:40','2026-12-16 18:22:40'),
(3,'wikipedia_en_',270,0,'Heuristic seed: general Wikipedia variants','2026-12-16 18:22:40','2026-12-16 18:22:40'),
(4,'ifixit_',50,0,'Heuristic seed: image-heavy repair guides','2026-12-16 18:22:40','2026-12-16 18:22:40'),
(5,'cooking.stackexchange.com_',200,0,'Heuristic seed: Stack Exchange Q&A','2026-12-16 18:22:40','2026-12-16 18:22:40'),
(6,'lrnselfreliance_',0,0,'Heuristic seed: video-only ZIM','2026-12-16 18:22:40','2026-12-16 18:22:40'),
(7,'ted_',0,0,'Heuristic seed: video-only ZIM','2026-12-16 18:22:40','2026-12-16 18:22:40'),
(8,'freedom-of-religion_',0,0,'Heuristic seed: video-only ZIM','2026-12-16 18:22:40','2026-12-16 18:22:40'),
(9,'',100,0,'Heuristic fallback','2026-12-16 18:22:40','2026-12-16 18:22:40');
/*!40000 ALTER TABLE `kb_ratio_registry` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `kv_store`
--

DROP TABLE IF EXISTS `kv_store`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `kv_store` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `key` varchar(255) NOT NULL,
  `value` text DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `kv_store_key_unique` (`key`)
) ENGINE=InnoDB AUTO_INCREMENT=12 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `kv_store`
--

LOCK TABLES `kv_store` WRITE;
/*!40000 ALTER TABLE `kv_store` DISABLE KEYS */;
INSERT INTO `kv_store` VALUES
(1,'chat.lastModel','llama3.1:8b','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(2,'ai.remoteOllamaUrl','http://192.168.1.50:11434','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(3,'ai.assistantCustomName','Maestro','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(4,'rag.minRelevance','0.6','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(5,'rag.enabled','true','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(6,'library.groundAnswers','false','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(7,'ai.ollamaFlashAttention','false','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(8,'ai.amdHsaOverride','11.0.0','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(9,'ai.contextWindow','16384','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(10,'ui.theme','dark','2026-12-16 18:22:45','2026-12-16 18:22:45'),
(11,'ui.hasVisitedEasySetup','true','2026-12-16 18:22:45','2026-12-16 18:22:45');
/*!40000 ALTER TABLE `kv_store` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `map_markers`
--

DROP TABLE IF EXISTS `map_markers`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `map_markers` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(255) NOT NULL,
  `longitude` double NOT NULL,
  `latitude` double NOT NULL,
  `color` varchar(20) NOT NULL DEFAULT 'orange',
  `custom_color` varchar(7) DEFAULT NULL,
  `icon` varchar(50) DEFAULT NULL,
  `icon_color` varchar(7) DEFAULT NULL,
  `visible` tinyint(1) NOT NULL DEFAULT 1,
  `marker_type` varchar(20) NOT NULL DEFAULT 'pin',
  `route_id` varchar(255) DEFAULT NULL,
  `route_order` int(11) DEFAULT NULL,
  `notes` text DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `map_markers`
--

LOCK TABLES `map_markers` WRITE;
/*!40000 ALTER TABLE `map_markers` DISABLE KEYS */;
/*!40000 ALTER TABLE `map_markers` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `services`
--

DROP TABLE IF EXISTS `services`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `services` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `service_name` varchar(255) NOT NULL,
  `container_image` varchar(255) NOT NULL,
  `container_command` varchar(255) DEFAULT NULL,
  `container_config` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`container_config`)),
  `installed` tinyint(1) DEFAULT 0,
  `depends_on` varchar(255) DEFAULT NULL,
  `is_dependency_service` tinyint(1) DEFAULT 0,
  `ui_location` varchar(255) DEFAULT NULL,
  `metadata` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`metadata`)),
  `created_at` timestamp NULL DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT NULL,
  `friendly_name` varchar(255) DEFAULT NULL,
  `description` varchar(255) DEFAULT NULL,
  `installation_status` varchar(255) NOT NULL DEFAULT 'idle',
  `icon` varchar(255) DEFAULT NULL,
  `powered_by` varchar(255) DEFAULT NULL,
  `display_order` int(11) DEFAULT 100,
  `source_repo` varchar(255) DEFAULT NULL,
  `available_update_version` varchar(50) DEFAULT NULL,
  `update_checked_at` timestamp NULL DEFAULT NULL,
  `is_custom` tinyint(1) NOT NULL DEFAULT 0,
  `category` varchar(255) DEFAULT NULL,
  `is_user_modified` tinyint(1) NOT NULL DEFAULT 0,
  `auto_update_enabled` tinyint(1) NOT NULL DEFAULT 0,
  `available_update_first_seen_at` timestamp NULL DEFAULT NULL,
  `auto_update_consecutive_failures` int(11) NOT NULL DEFAULT 0,
  `auto_update_disabled_reason` varchar(255) DEFAULT NULL,
  `custom_url` varchar(255) DEFAULT NULL,
  `is_deprecated` tinyint(1) NOT NULL DEFAULT 0,
  `is_link_tile` tinyint(1) NOT NULL DEFAULT 0,
  `link_color` varchar(20) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `services_service_name_unique` (`service_name`),
  KEY `services_depends_on_foreign` (`depends_on`),
  CONSTRAINT `services_depends_on_foreign` FOREIGN KEY (`depends_on`) REFERENCES `services` (`service_name`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=21 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `services`
--

LOCK TABLES `services` WRITE;
/*!40000 ALTER TABLE `services` DISABLE KEYS */;
INSERT INTO `services` VALUES
(1,'nomad_kiwix_server','ghcr.io/kiwix/kiwix-serve:3.8.1','--library /data/kiwix-library.xml --monitorLibrary --address=all','{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"Binds\":[\"/opt/project-nomad/storage/zim:/data\"],\"PortBindings\":{\"8080/tcp\":[{\"HostPort\":\"8090\"}]}},\"ExposedPorts\":{\"8080/tcp\":{}}}',1,NULL,0,'8090',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','Information Library','Offline access to Wikipedia, medical references, how-to guides, and encyclopedias','idle','IconBooks','Kiwix',1,'https://github.com/kiwix/kiwix-tools',NULL,NULL,0,'education',0,0,NULL,0,NULL,NULL,0,0,NULL),
(2,'nomad_qdrant','qdrant/qdrant:v1.16',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"Binds\":[\"/opt/project-nomad/storage/qdrant:/qdrant/storage\"],\"PortBindings\":{\"6333/tcp\":[{\"HostPort\":\"6333\"}],\"6334/tcp\":[{\"HostPort\":\"6334\"}]}},\"ExposedPorts\":{\"6333/tcp\":{},\"6334/tcp\":{}},\"Env\":[\"QDRANT__TELEMETRY_DISABLED=true\"]}',1,NULL,1,'6333',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','Qdrant Vector Database','Vector database for storing and searching embeddings','idle','IconRobot',NULL,100,'https://github.com/qdrant/qdrant',NULL,NULL,0,NULL,0,0,NULL,0,NULL,NULL,0,0,NULL),
(3,'nomad_ollama','ollama/ollama:0.33.3','serve','{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"Binds\":[\"/opt/project-nomad/storage/ollama:/root/.ollama\"],\"PortBindings\":{\"11434/tcp\":[{\"HostPort\":\"11434\"}]}},\"ExposedPorts\":{\"11434/tcp\":{}}}',1,'nomad_qdrant',0,'/chat',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','AI Assistant','Local AI chat that runs entirely on your hardware - no internet required','idle','IconWand','Ollama',3,'https://github.com/ollama/ollama',NULL,NULL,0,'ai',0,0,NULL,0,NULL,NULL,0,0,NULL),
(4,'nomad_cyberchef','ghcr.io/gchq/cyberchef:10.24.0',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"80/tcp\":[{\"HostPort\":\"8100\"}]}},\"ExposedPorts\":{\"80/tcp\":{}}}',0,NULL,0,'8100',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','Data Tools','Swiss Army knife for data encoding, encryption, and analysis','idle','IconChefHat','CyberChef',11,'https://github.com/gchq/CyberChef',NULL,NULL,0,'utility',0,0,NULL,0,NULL,NULL,0,0,NULL),
(5,'nomad_flatnotes','dullage/flatnotes:v5.5.4',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"8080/tcp\":[{\"HostPort\":\"8200\"}]},\"Binds\":[\"/opt/project-nomad/storage/flatnotes:/data\"]},\"ExposedPorts\":{\"8080/tcp\":{}},\"Env\":[\"FLATNOTES_AUTH_TYPE=none\"]}',1,NULL,0,'8200',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','Notes','Simple note-taking app with local storage','error','IconNotes','FlatNotes',10,'https://github.com/dullage/flatnotes',NULL,NULL,0,'productivity',0,0,NULL,0,NULL,NULL,0,0,NULL),
(6,'nomad_kolibri_2','learningequality/kolibri:0.19.4',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"8080/tcp\":[{\"HostPort\":\"8310\"}],\"8311/tcp\":[{\"HostPort\":\"8311\"}]},\"Binds\":[\"/opt/project-nomad/storage/kolibri-gen2:/kolibri\"]},\"ExposedPorts\":{\"8080/tcp\":{},\"8311/tcp\":{}},\"Env\":[\"KOLIBRI_ZIP_CONTENT_PORT=8311\"]}',0,NULL,0,'8310',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','Education Platform (Gen 2)','Interactive learning platform with video courses and exercises','idle','IconSchool','Kolibri',2,'https://github.com/learningequality/kolibri',NULL,NULL,0,'education',0,0,NULL,0,NULL,NULL,0,0,NULL),
(7,'nomad_stirling_pdf','ghcr.io/stirling-tools/s-pdf:2.13.1',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"8080/tcp\":[{\"HostPort\":\"8400\"}]},\"Binds\":[\"/opt/project-nomad/storage/stirling-pdf/configs:/configs\",\"/opt/project-nomad/storage/stirling-pdf/logs:/logs\"]},\"ExposedPorts\":{\"8080/tcp\":{}},\"Env\":[\"SECURITY_ENABLELOGIN=false\",\"LANGS=en_GB\"]}',0,NULL,0,'8400',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','Stirling PDF','Locally-hosted PDF manipulation tool — merge, split, compress, convert, and more','idle','IconFileDescription','Stirling-Tools',20,'https://github.com/Stirling-Tools/Stirling-PDF',NULL,NULL,0,'productivity',0,0,NULL,0,NULL,NULL,0,0,NULL),
(8,'nomad_filebrowser','filebrowser/filebrowser:v2','--root /srv --database /db/.filebrowser.db','{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"80/tcp\":[{\"HostPort\":\"8410\"}]},\"Binds\":[\"/opt/project-nomad/storage/filebrowser/files:/srv\",\"/opt/project-nomad/storage/filebrowser/db:/db\",\"/opt/project-nomad/storage/books:/srv/books\",\"/opt/project-nomad/storage/maps:/srv/maps\",\"/opt/project-nomad/storage/media:/srv/media\",\"/opt/project-nomad/storage/kb_uploads:/srv/kb_uploads\",\"/opt/project-nomad/storage/zim:/srv/zim\"]},\"ExposedPorts\":{\"80/tcp\":{}},\"Env\":[\"FB_USERNAME=admin\",\"FB_PASSWORD=$2a$10$Dvu3XTiLxvPTzvdOKu6y6.AmadN6Zt0ddLwK.8MQ.RCIQWunWBQXa\"],\"User\":\"root\"}',0,NULL,0,'8410',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','File Browser','Web-based file manager — browse, upload, download, and organize files on your device','idle','IconFolderOpen','FileBrowser',21,'https://github.com/filebrowser/filebrowser',NULL,NULL,0,'utility',0,0,NULL,0,NULL,NULL,0,0,NULL),
(9,'nomad_calibreweb','linuxserver/calibre-web:0.6.26-ls386',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"8083/tcp\":[{\"HostPort\":\"8420\"}]},\"Binds\":[\"/opt/project-nomad/storage/calibreweb/config:/config\",\"/opt/project-nomad/storage/books:/books\"]},\"ExposedPorts\":{\"8083/tcp\":{}},\"Env\":[\"PUID=1000\",\"PGID=1000\"]}',0,NULL,0,'8420','{\"minMemoryMB\":512,\"minDiskMB\":5120}','2026-12-16 18:22:43','2026-12-16 18:22:43','Calibre Web','Web-based e-book reader and library manager for your Calibre collection','idle','IconBook','Calibre-Web',22,'https://github.com/janeczku/calibre-web',NULL,NULL,0,'media',0,0,NULL,0,NULL,NULL,0,0,NULL),
(10,'nomad_it_tools','ghcr.io/corentinth/it-tools:2024.10.22-7ca5933',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"80/tcp\":[{\"HostPort\":\"8430\"}]}},\"ExposedPorts\":{\"80/tcp\":{}}}',0,NULL,0,'8430',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','IT Tools','Collection of handy utilities for developers — UUID, hash, encoding, formatters, and more','idle','IconTool','IT-Tools',23,'https://github.com/CorentinTh/it-tools',NULL,NULL,0,'utility',0,0,NULL,0,NULL,NULL,0,0,NULL),
(11,'nomad_excalidraw','excalidraw/excalidraw:sha-4bfc5bb',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"80/tcp\":[{\"HostPort\":\"8440\"}]}},\"ExposedPorts\":{\"80/tcp\":{}}}',0,NULL,0,'8440',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','Excalidraw','Virtual whiteboard for sketching hand-drawn-style diagrams — works fully offline','idle','IconPencil','Excalidraw',24,'https://github.com/excalidraw/excalidraw',NULL,NULL,0,'productivity',0,0,NULL,0,NULL,NULL,0,0,NULL),
(12,'nomad_meshtastic_web','ghcr.io/meshtastic/web:2.7.1',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"8080/tcp\":[{\"HostPort\":\"8450\"}]}},\"ExposedPorts\":{\"8080/tcp\":{}}}',0,NULL,0,'8450',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','Meshtastic Web','Browser-based client for managing Meshtastic mesh radio devices','idle','IconWifi','Meshtastic',30,'https://github.com/meshtastic/web',NULL,NULL,0,'networking',0,0,NULL,0,NULL,NULL,0,0,NULL),
(13,'nomad_meshcore_web','ghcr.io/axistem-dev/meshcore-web:v1.45.0',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"443/tcp\":[{\"HostPort\":\"8500\"}]},\"Binds\":[\"/opt/project-nomad/storage/meshcore-web/nginx-ssl.conf:/etc/nginx/conf.d/default.conf:ro\",\"/opt/project-nomad/storage/meshcore-web/certs:/certs:ro\"]},\"ExposedPorts\":{\"443/tcp\":{}}}',0,NULL,0,'https:8500',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','MeshCore Web','Browser-based client for MeshCore mesh radio devices','idle','IconAntenna','MeshCore',32,'https://github.com/aXistem-dev/meshcore-web',NULL,NULL,0,'networking',0,0,NULL,0,NULL,NULL,0,0,NULL),
(14,'nomad_homebox','ghcr.io/sysadminsmedia/homebox:0.26.2',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"7745/tcp\":[{\"HostPort\":\"8470\"}]},\"Binds\":[\"/opt/project-nomad/storage/homebox:/data\"]},\"ExposedPorts\":{\"7745/tcp\":{}}}',0,NULL,0,'8470',NULL,'2026-12-16 18:22:43','2026-12-16 18:22:43','Homebox','Home inventory and asset management — track everything you own','idle','IconBox','Homebox',25,'https://github.com/sysadminsmedia/homebox',NULL,NULL,0,'productivity',0,0,NULL,0,NULL,NULL,0,0,NULL),
(15,'nomad_vaultwarden','vaultwarden/server:1.36.0',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"80/tcp\":[{\"HostPort\":\"8480\"}]},\"Binds\":[\"/opt/project-nomad/storage/vaultwarden:/data\"]},\"ExposedPorts\":{\"80/tcp\":{}},\"Env\":[\"WEBSOCKET_ENABLED=true\",\"ROCKET_TLS={certs=\\\"/data/cert.pem\\\",key=\\\"/data/key.pem\\\"}\"]}',0,NULL,0,'https:8480','{\"minMemoryMB\":256,\"minDiskMB\":512}','2026-12-16 18:22:43','2026-12-16 18:22:43','Vaultwarden','Lightweight Bitwarden-compatible password manager server — secure your credentials offline','idle','IconShieldLock','Vaultwarden',26,'https://github.com/dani-garcia/vaultwarden',NULL,NULL,0,'security',0,0,NULL,0,NULL,NULL,0,0,NULL),
(16,'nomad_jellyfin','jellyfin/jellyfin:10.11.11',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"8096/tcp\":[{\"HostPort\":\"8490\"}]},\"Binds\":[\"/opt/project-nomad/storage/jellyfin/config:/config\",\"/opt/project-nomad/storage/jellyfin/cache:/cache\",\"/opt/project-nomad/storage/media:/media\"]},\"ExposedPorts\":{\"8096/tcp\":{}}}',1,NULL,0,'8490','{\"minMemoryMB\":2048,\"minDiskMB\":20480}','2026-12-16 18:22:43','2026-12-16 18:22:43','Jellyfin','Open-source media server — stream your video, music, and photo libraries','idle','IconMovie','Jellyfin',27,'https://github.com/jellyfin/jellyfin',NULL,NULL,0,'media',0,1,NULL,0,NULL,'https://jellyfin.home.lan',0,0,NULL),
(17,'nomad_translate','ghcr.io/eyeoverthink/fraymus-ultimate-translate:0.1.2',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"8391/tcp\":[{\"HostPort\":\"8460\"}]},\"Binds\":[\"/opt/project-nomad/storage/translate/models:/models\"]},\"ExposedPorts\":{\"8391/tcp\":{}},\"Env\":[\"KIWIX=http://nomad_kiwix_server:8080\",\"TRANSLATE_LANGS=fr,es,de\",\"WORKERS=8\"]}',0,'nomad_kiwix_server',0,'8460','{\"minMemoryMB\":1536,\"minDiskMB\":1024}','2026-12-16 18:22:43','2026-12-16 18:22:43','Translated Library','Read the Information Library in another language. Machine translation that works offline, on CPU','idle','IconWorld','Bergamot',28,'https://github.com/browsermt/bergamot-translator',NULL,NULL,0,'education',0,0,NULL,0,NULL,NULL,0,0,NULL),
(18,'nomad_agent_factory','ghcr.io/eyeoverthink/agent-factory:0.1.0',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"8080/tcp\":[{\"HostPort\":\"8510\"}]},\"Binds\":[\"/opt/project-nomad/storage/agent-factory:/data\"]},\"ExposedPorts\":{\"8080/tcp\":{}}}',0,NULL,0,'8510','{\"minMemoryMB\":256,\"minDiskMB\":512}','2026-12-16 18:22:43','2026-12-16 18:22:43','Agent Factory','Wizard that builds a ready-to-run agent workspace and downloads it as a zip','idle','IconRobot',NULL,29,'https://github.com/eyeoverthink/agent-factory',NULL,NULL,0,'ai',0,0,NULL,0,NULL,NULL,0,0,NULL),
(19,'nomad_custom_uptime_board','louislam/uptime-kuma:1.23.16',NULL,'{\"HostConfig\":{\"RestartPolicy\":{\"Name\":\"unless-stopped\"},\"PortBindings\":{\"3001/tcp\":[{\"HostPort\":\"3001\"}]},\"Memory\":536870912,\"NanoCpus\":1000000000,\"Binds\":[\"/opt/project-nomad/storage/uptime:/app/data\"]},\"ExposedPorts\":{\"3001/tcp\":{}},\"Env\":[\"TZ=America/Los_Angeles\"]}',1,NULL,0,'3001',NULL,'2026-12-16 18:22:45','2026-12-16 18:22:45','Uptime board',NULL,'idle','IconBrandDocker',NULL,100,NULL,NULL,NULL,1,'custom',0,0,NULL,0,NULL,NULL,0,0,NULL),
(20,'nomad_link_nas','',NULL,NULL,1,NULL,0,NULL,NULL,'2026-12-16 18:22:45','2026-12-16 18:22:45','NAS','The NAS in the closet','idle','IconServer',NULL,90,NULL,NULL,NULL,0,'Links',1,0,NULL,0,NULL,'http://192.168.1.20:5000',0,1,'#3b82f6');
/*!40000 ALTER TABLE `services` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `wikipedia_selections`
--

DROP TABLE IF EXISTS `wikipedia_selections`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `wikipedia_selections` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `option_id` varchar(255) NOT NULL,
  `url` varchar(255) DEFAULT NULL,
  `filename` varchar(255) DEFAULT NULL,
  `status` enum('none','downloading','installed','failed') DEFAULT 'none',
  `created_at` timestamp NULL DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `wikipedia_selections`
--

LOCK TABLES `wikipedia_selections` WRITE;
/*!40000 ALTER TABLE `wikipedia_selections` DISABLE KEYS */;
/*!40000 ALTER TABLE `wikipedia_selections` ENABLE KEYS */;
UNLOCK TABLES;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

-- Dump completed on 2026-12-16 18:22:49
