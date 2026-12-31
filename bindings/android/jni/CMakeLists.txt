cmake_minimum_required(VERSION 3.22.1)
project(tandem_jni C)

add_library(tandem_jni SHARED tandem_jni.c)
target_include_directories(tandem_jni PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../../../embedded")
target_link_libraries(tandem_jni PRIVATE tandem_sdk)
