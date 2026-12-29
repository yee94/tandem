#import "../cli/native/permissions.h"

int32_t tandem_desktop_permissions(void) {
    uint8_t screen, input;
    tandem_rd_check_permissions(&screen, &input);
    return screen | (input << 1);
}
